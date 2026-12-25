// SPDX-License-Identifier: MIT
/**
 * The MCP server's Rust toolchain upgrade. Graph jobs sync source first
 * (`rustSourceFirst`): when the route's index is not cached they publish
 * source-only Rust answers with state `stale`. The server then runs
 * `pymtheg graph index` for the checkout in its own process, which runs the
 * route and publishes its answers; later queries read them. The graph job
 * slot stays free meanwhile. At most one upgrade runs; one that fails is
 * not started again until the next explicit index. Closing the server stops
 * it: the CLI ends its toolchain processes on SIGTERM.
 *
 * Every server on a project and its auto-sync daemon find the same edit and
 * start one each. They take turns (`upgradeTurn`): the first makes the run,
 * and those after it find its answers stored. Each has the environment of
 * its own starter, which build scripts can ask for.
 *
 * The run holds one end of a pipe from its starter (its stdin). The system
 * closes that when the starter ends in any way, also killed, and the run
 * then stops as on SIGTERM (`endWithStarter`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { fstatSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** Set for a `graph index` that makes the route's default pass only. */
export const ONE_RUST_PASS = "PYMTHEG_ONE_RUST_PASS";

export interface RustUpgrade {
  readonly root: string;
  readonly launch: (root: string) => ChildProcess;
  child: ChildProcess | undefined;
  /** The last upgrade exited unsuccessfully. */
  failed: boolean;
  closed: boolean;
  /** Settles when the running upgrade exits (tests wait on it). */
  exited: Promise<void>;
}

const cliMain = () => fileURLToPath(new URL("../cli/main.js", import.meta.url));

/** A `graph index` in its own process, told by a variable which part it makes. */
export const launchIndex = (root: string, part: string): ChildProcess =>
  spawn(
    process.execPath,
    [cliMain(), "graph", "index", "--root", root, "--json"],
    {
      cwd: root,
      stdio: ["pipe", "ignore", "ignore"],
      detached: true,
      env: { ...process.env, [part]: "1" },
    },
  );

export function createRustUpgrade(
  root: string,
  launch?: (root: string) => ChildProcess,
): RustUpgrade {
  return {
    root,
    launch:
      launch ??
      // An edit waits for this process: the second pass, for code behind
      // features, is left to an explicit index or a quiet time.
      ((at) => launchIndex(at, ONE_RUST_PASS)),
    child: undefined,
    failed: false,
    closed: false,
    exited: Promise.resolve(),
  };
}

/**
 * An upgrade process's turn, before it reads anything: settles once no other
 * one works on the project. The system owns the lock, so one that is killed
 * ends its turn too. Where no lock can be made, nothing is waited for.
 */
export async function upgradeTurn(
  start: string,
  signal: AbortSignal,
): Promise<{ close(): void } | undefined> {
  const [{ tryLock }, { findProjectRoot, storagePath }] = await Promise.all([
    import("../graph/languages/rust/toolchain-run-folder.js"),
    import("../storage/local.js"),
  ]);
  const path = storagePath(findProjectRoot(start), "rustUpgrade", true);
  for (;;) {
    const lock = tryLock(path);
    if (lock !== "held") return lock;
    await sleep(250, undefined, { signal });
  }
}

/** After a graph job: start the upgrade when its answer left the route pending. */
export function upgradeAfter(
  upgrade: RustUpgrade,
  rustState: unknown,
  explicitIndex: boolean,
): void {
  if (explicitIndex) upgrade.failed = false;
  if (
    rustState !== "stale" ||
    upgrade.child ||
    upgrade.failed ||
    upgrade.closed
  )
    return;
  const child = upgrade.launch(upgrade.root);
  upgrade.child = child;
  upgrade.exited = new Promise((resolve) => {
    const done = (failed: boolean) => {
      if (upgrade.child !== child) return;
      upgrade.child = undefined;
      upgrade.failed = failed;
      resolve();
    };
    child.once("error", () => done(true));
    // 2: it finished, with a file that does not parse, say.
    child.once("exit", (code) => done(code !== 0 && code !== 2));
  });
  child.unref();
  // Held for as long as this process lives, without keeping it alive.
  child.stdin?.on("error", () => {});
  (child.stdin as { unref?: () => void } | null)?.unref?.();
}

/**
 * For a run a server or the daemon started: `stop` once that process is
 * gone. Without the pipe (an older starter gives none) nothing is watched.
 */
export function endWithStarter(stop: () => void): void {
  try {
    const stdin = fstatSync(0);
    if (!stdin.isFIFO() && !stdin.isSocket()) return;
  } catch {
    return;
  }
  process.stdin.once("end", stop).once("error", stop).resume();
  (process.stdin as { unref?: () => void }).unref?.();
}

/** Stops a running upgrade (its process group) and starts no more. */
export async function closeRustUpgrade(upgrade: RustUpgrade): Promise<void> {
  upgrade.closed = true;
  await stopRustUpgrade(upgrade);
}

/** Stops a running upgrade; a later one may start. With `graceMs` it is
 * killed when it has not gone by then: a busy machine can keep it from the
 * processor, and an edit waits. Its tools end with it (process-guard.ts), and
 * a graph it was writing is whole again after the next sync. */
export async function stopRustUpgrade(
  upgrade: RustUpgrade,
  graceMs?: number,
): Promise<void> {
  const child = upgrade.child;
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  // Now something waits for it: without this the process ends in that wait.
  child.ref();
  const hard =
    graceMs === undefined
      ? undefined
      : setTimeout(() => {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, graceMs);
  await upgrade.exited;
  clearTimeout(hard);
}
