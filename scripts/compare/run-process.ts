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
import { repoDir } from "./lib/common.ts";
import type { Repo } from "./lib/common.ts";
import type { Outcome } from "./lib/report.ts";
import type { Options } from "./run-args.ts";

/** What one finished command left behind. */
export type RunResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  wallMs: number;
  peakKb: number | undefined;
  stdout: string;
  stderr: string;
};

export function binFor(tool: string, o: Options) {
  if (o.bins[tool]) return resolve(o.bins[tool]);
  const d = o.toolsDir ? resolve(o.toolsDir) : undefined;
  const guesses: Record<string, string | undefined> = {
    pymtheg: d && join(d, "pym", "node_modules", ".bin", "pymtheg"),
    codegraph: d && join(d, "cg", "node_modules", ".bin", "codegraph"),
    graphify: d && join(d, "gfy", "bin", "graphify"),
  };
  return guesses[tool];
}

/** Run one command with a wall limit; record exit, wall time and peak RSS. */
export function run(
  args: string[],
  {
    cwd,
    env,
    timeoutMs,
    stdoutFile,
    stderrFile,
    isolate,
    timeFile,
  }: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    stdoutFile?: string | undefined;
    stderrFile?: string;
    isolate: boolean;
    timeFile: string;
  },
) {
  return new Promise<RunResult>((done) => {
    const prefix: string[] = [];
    const hasTime = existsSync("/usr/bin/time");
    if (hasTime) prefix.push("/usr/bin/time", "-f", "%e %M", "-o", timeFile);
    if (isolate) prefix.push("unshare", "-rn");
    const full = [...prefix, ...args];
    const t0 = performance.now();
    let out: Buffer;
    let err: Buffer;
    const chunks: { out: Buffer[]; err: Buffer[] } = { out: [], err: [] };
    const child = spawn(full[0]!, full.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (b: Buffer) => chunks.out.push(b));
    child.stderr.on("data", (b: Buffer) => chunks.err.push(b));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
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
      let peakKb: number | undefined;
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
  return new Promise<boolean>((done) => {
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
export async function requireIsolation(
  isolate: boolean,
  probe: () => Promise<boolean> = probeIsolation,
) {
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
export const sameIsolation = (outcome: Outcome | undefined, isolate: boolean) =>
  outcome?.isolated === isolate;

export function isolationMismatches(
  outDir: string,
  repos: Repo[],
  tools: string[],
  isolate: boolean,
) {
  const found: string[] = [];
  for (const r of repos)
    for (const t of tools) {
      const f = join(outDir, "repos", repoDir(r.id), t, "outcome.json");
      if (existsSync(f) && !sameIsolation(readJson<Outcome>(f), isolate))
        found.push(`${r.id}/${t}`);
    }
  return found;
}

export class Pool {
  declare n: number;
  declare active: number;
  declare queue: (() => void)[];
  constructor(n: number) {
    this.n = n;
    this.active = 0;
    this.queue = [];
  }
  async use<T>(fn: () => Promise<T>) {
    if (this.active >= this.n)
      await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

export const writeJson = (file: string, value: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1) + "\n");
  renameSync(tmp, file);
};
export const readJson = <T>(file: string) =>
  JSON.parse(readFileSync(file, "utf8")) as T;
export const tail = (s: string, n = 1500) =>
  s.length > n ? `…${s.slice(-n)}` : s;
export const scrub = (s: string, o: Pick<Options, "work" | "out">) =>
  s
    .split(o.work)
    .join("$WORK")
    .split(o.out)
    .join("$OUT")
    .split(process.env.HOME ?? "\u0000")
    .join("~");

export const log = (s: string) => process.stderr.write(`[compare] ${s}\n`);
