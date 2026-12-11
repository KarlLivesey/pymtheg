// SPDX-License-Identifier: MIT
// Docker images the acceptance harness uses, shared safely between runs that
// overlap on one server (the gate, the selftest's many runs, reviewers' runs).
//
// Every run registers each image it uses before it looks for it, in a small
// locked state file under ~/.cache/pymtheg-acceptance, and drops its
// registrations when it ends. An image a run pulled itself is recorded as
// pulled; a recorded image is removed only by a run that ends when no live
// run has it registered and no container uses it. So one run's clean-up can
// never remove an image between another run's check and its `docker run
// --pull never` (the registration comes first, under the same lock as the
// removal). Images the harness did not pull are never removed.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The outcome of one finished command. */
export type Done = { status: number | null; stdout: string; stderr: string };

/** Commands started by `exec` that have not finished, killed when a run is stopped. */
export const running = new Set<ChildProcess>();

/** Run a command without blocking the event loop, so scenarios overlap. */
export function exec(
  cmd: string,
  args: string[],
  input?: NodeJS.ArrayBufferView,
): Promise<Done> {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    });
    running.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (d) => (stdout += d));
    child.stderr!.on("data", (d) => (stderr += d));
    child.on("error", (e) => (stderr += String(e)));
    child.on("close", (status) => {
      running.delete(child);
      done({ status, stdout, stderr });
    });
    if (input) child.stdin!.end(input);
  });
}
const dockerSync = (...args: string[]) =>
  spawnSync("docker", args, { encoding: "utf8" });

const STATE = join(homedir(), ".cache/pymtheg-acceptance");
/** Images some run of this harness pulled (one per line). */
const PULLED_FILE = join(STATE, "pulled-images");
/** Images in use: `<image>\t<pid>` per line. */
const USERS_FILE = join(STATE, "image-users");

function withLock<T>(fn: () => T): T {
  mkdirSync(STATE, { recursive: true });
  const lock = join(STATE, "lock");
  for (let i = 0; i < 300; i++) {
    try {
      mkdirSync(lock);
      try {
        return fn();
      } finally {
        rmSync(lock, { recursive: true, force: true });
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      // A lock older than ten minutes belongs to a dead run.
      try {
        if (Date.now() - statSync(lock).mtimeMs > 600_000)
          rmSync(lock, { recursive: true, force: true });
      } catch {
        // Another run removed or replaced the lock; retry.
      }
      spawnSync("sleep", ["0.1"]);
    }
  }
  throw Error("could not take " + lock);
}
const readLines = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
const writeLines = (file: string, lines: string[]) =>
  writeFileSync(file, lines.length ? lines.join("\n") + "\n" : "");

/** Whether `pid` is a live run of this harness (an older checkout's run.mjs counts). */
export function harnessAlive(pid: string) {
  try {
    return /scripts\/acceptance\/run\.(?:ts|mjs)/.test(
      readFileSync(`/proc/${pid}/cmdline`, "utf8"),
    );
  } catch {
    return false;
  }
}

/**
 * Make `image` present for this run: register this run as its user, then
 * pull it if it is absent (recording the pull, so it is cleaned up later).
 */
export async function acquireImage(image: string) {
  const me = `${image}\t${process.pid}`;
  withLock(() => {
    const users = readLines(USERS_FILE);
    if (!users.includes(me)) writeLines(USERS_FILE, [...users, me]);
  });
  if ((await exec("docker", ["image", "inspect", image])).status === 0)
    return { ok: true, note: "" };
  // It was absent a moment ago, so it is the harness's to clean up, whatever
  // was on the server when the run started. Recorded before the pull, so a
  // run stopped mid-pull leaves no image nobody would remove.
  withLock(() => {
    const pulled = readLines(PULLED_FILE);
    if (!pulled.includes(image)) writeLines(PULLED_FILE, [...pulled, image]);
  });
  const r = await exec("docker", ["pull", "-q", image]);
  return { ok: r.status === 0, note: r.stderr.trim().slice(-300) };
}

/**
 * Drop this run's registrations (and those of runs that died), then remove
 * each pulled image that no live run uses and no container uses. Synchronous:
 * it also runs from signal handlers.
 */
export function releaseImages(removeUnused: boolean, log: (s: string) => void) {
  withLock(() => {
    const users = readLines(USERS_FILE).filter((line) => {
      const pid = line.split("\t")[1]!;
      return pid !== String(process.pid) && harnessAlive(pid);
    });
    writeLines(USERS_FILE, users);
    if (!removeUnused) return;
    const inUse = new Set(users.map((line) => line.split("\t")[0]));
    const keep: string[] = [];
    for (const image of readLines(PULLED_FILE)) {
      if (inUse.has(image)) keep.push(image);
      else if (
        dockerSync(
          "ps",
          "-a",
          "-q",
          "--filter",
          `ancestor=${image}`,
        ).stdout.trim()
      ) {
        log(`keeping ${image}: still used by a container`);
        keep.push(image);
      } else if (
        dockerSync("image", "inspect", image).status === 0 &&
        dockerSync("image", "rm", image).status !== 0
      )
        keep.push(image);
    }
    writeLines(PULLED_FILE, keep);
  });
}
