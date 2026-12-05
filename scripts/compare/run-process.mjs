// SPDX-License-Identifier: MIT
// Process, isolation and file helpers shared by the comparison steps.

import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { repoDir } from "./lib/common.mjs";

export function binFor(tool, o) {
  if (o.bins[tool]) return resolve(o.bins[tool]);
  const d = o.toolsDir ? resolve(o.toolsDir) : undefined;
  const guesses = {
    pymtheg: d && join(d, "pym", "node_modules", ".bin", "pymtheg"),
    codegraph: d && join(d, "cg", "node_modules", ".bin", "codegraph"),
    graphify: d && join(d, "gfy", "bin", "graphify"),
  };
  return guesses[tool];
}

/** Run one command with a wall limit; record exit, wall time and peak RSS. */
export function run(
  args,
  { cwd, env, timeoutMs, stdoutFile, stderrFile, isolate, timeFile },
) {
  return new Promise((done) => {
    const prefix = [];
    const hasTime = existsSync("/usr/bin/time");
    if (hasTime) prefix.push("/usr/bin/time", "-f", "%e %M", "-o", timeFile);
    if (isolate) prefix.push("unshare", "-rn");
    const full = [...prefix, ...args];
    const t0 = performance.now();
    let out;
    let err;
    const chunks = { out: [], err: [] };
    const child = spawn(full[0], full.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (b) => chunks.out.push(b));
    child.stderr.on("data", (b) => chunks.err.push(b));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The process group has already exited.
      }
    }, timeoutMs);
    child.on("error", (e) => chunks.err.push(Buffer.from(String(e))));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const wallMs = performance.now() - t0;
      out = Buffer.concat(chunks.out);
      err = Buffer.concat(chunks.err);
      if (stdoutFile) writeFileSync(stdoutFile, out);
      if (stderrFile) writeFileSync(stderrFile, err);
      let peakKb;
      if (hasTime && existsSync(timeFile)) {
        const m = /(\d+(?:\.\d+)?) (\d+)\s*$/.exec(
          readFileSync(timeFile, "utf8"),
        );
        if (m) peakKb = Number(m[2]);
      }
      done({
        code,
        signal,
        timedOut,
        wallMs,
        peakKb,
        stdout: out.toString("utf8"),
        stderr: err.toString("utf8"),
      });
    });
  });
}

export function probeIsolation(command = "unshare") {
  return new Promise((done) => {
    const c = spawn(command, ["-rn", "true"], { stdio: "ignore" });
    c.on("error", () => done(false));
    c.on("close", (code) => done(code === 0));
  });
}

/**
 * Tools run without network by default. If that cannot be arranged the run
 * stops, rather than quietly running the tools with network; `--no-isolate`
 * runs them with network on purpose and the results record `isolated: false`.
 */
export async function requireIsolation(isolate, probe = probeIsolation) {
  if (!isolate) return false;
  if (await probe()) return true;
  throw new Error(
    "cannot run the tools without network: `unshare -rn true` failed (util-linux missing, or unprivileged user namespaces are off). Fix that, or pass --no-isolate to run the tools with network; the results then record isolated: false.",
  );
}

/**
 * A kept tool result is reused only when it was recorded in the same network
 * mode as this run; otherwise a normal run reruns the tool and a
 * `--renormalise` run (which cannot rerun tools) stops.
 */
export const sameIsolation = (outcome, isolate) =>
  outcome?.isolated === isolate;

export function isolationMismatches(outDir, repos, tools, isolate) {
  const found = [];
  for (const r of repos)
    for (const t of tools) {
      const f = join(outDir, "repos", repoDir(r.id), t, "outcome.json");
      if (existsSync(f) && !sameIsolation(readJson(f), isolate))
        found.push(`${r.id}/${t}`);
    }
  return found;
}

export class Pool {
  constructor(n) {
    this.n = n;
    this.active = 0;
    this.queue = [];
  }
  async use(fn) {
    if (this.active >= this.n) await new Promise((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

export const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1) + "\n");
  renameSync(tmp, file);
};
export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
export const tail = (s, n = 1500) => (s.length > n ? `…${s.slice(-n)}` : s);
export const scrub = (s, o) =>
  s
    .split(o.work)
    .join("$WORK")
    .split(o.out)
    .join("$OUT")
    .split(process.env.HOME ?? "\u0000")
    .join("~");

export const log = (s) => process.stderr.write(`[compare] ${s}\n`);
