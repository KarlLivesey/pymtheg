// SPDX-License-Identifier: MIT
// Running one command: process groups, timeouts, peak memory and the PATH
// shim and spawn traces it leaves.

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import {
  BACKEND_ARGUMENT,
  BACKEND_PROGRAM,
  TOOLCHAIN_PROGRAM,
} from "./wording.ts";
import { PROJECT, SHIM_LOG, SPAWN_LOG, baseEnv } from "./driver-env.ts";

/** What running one command produced. */
export type CommandResult = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  durationMs: number;
  peakRssKiB: number | null;
  stdout: string;
  stderr: string;
};
/** A backend or toolchain process seen during a step. */
export type Call = {
  tool: string;
  args: string[];
  via: string;
  pid?: string | undefined;
  ppid?: string | undefined;
  cwd?: string | undefined;
  exec?: string | undefined;
  detail: string;
};
/** One process start from the spawn trace. */
export type Spawn = { path: string; args: string[] };

// ---------------------------------------------------------------- running

export function killGroup(child: ChildProcess, signal: NodeJS.Signals) {
  // npx does not forward signals, so signal the whole process group, as a
  // terminal's Ctrl-C does.
  try {
    process.kill(-child.pid!, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The child has already exited.
    }
  }
}

export function run(
  cmd: string[],
  {
    cwd = PROJECT,
    timeoutMs = 900_000,
  }: { cwd?: string | undefined; timeoutMs?: number } = {},
) {
  return new Promise<CommandResult>((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(cmd[0]!, cmd.slice(1), {
      cwd,
      env: baseEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const out: Buffer[] = [],
      err: Buffer[] = [];
    let timedOut = false;
    const peak = watchMemory(child.pid!);
    // A safety stop for a hung step, never a speed assertion.
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, "SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => err.push(Buffer.from(String(e))));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        signal,
        timedOut,
        durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        peakRssKiB: peak.stop(),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

/** Peak resident memory of a process tree, sampled from /proc (observation; a lower bound). */
function watchMemory(rootPid: number) {
  let peak = 0;
  const sample = () => {
    const children = new Map<number, number[]>();
    for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const ppid = Number(
          stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1],
        );
        if (!children.has(ppid)) children.set(ppid, []);
        children.get(ppid)!.push(Number(pid));
      } catch {
        // The process exited while the table was read.
      }
    }
    const queue = [rootPid];
    while (queue.length) {
      const pid = queue.pop()!;
      try {
        const m = /VmHWM:\s+(\d+)/.exec(
          readFileSync(`/proc/${pid}/status`, "utf8"),
        );
        if (m) peak = Math.max(peak, Number(m[1]));
      } catch {
        // The process exited while it was being measured.
      }
      queue.push(...(children.get(pid) ?? []));
    }
  };
  const timer = setInterval(sample, 200);
  sample();
  return {
    stop() {
      clearInterval(timer);
      return peak || null;
    },
  };
}

export function resetTraces() {
  writeFileSync(SHIM_LOG, "");
  writeFileSync(SPAWN_LOG, "");
}

/** Every backend or toolchain process started during the step, from the PATH shims and the spawn trace. */
export function readTraces() {
  const calls: Call[] = [];
  const spawns: Spawn[] = [];
  for (const line of readFileSync(SHIM_LOG, "utf8")
    .split("\n")
    .filter(Boolean)) {
    const [call, facts = ""] = line.split("\t");
    const [tool, ...args] = call!.split(" ");
    const fact = (key: string) =>
      new RegExp(`(?:^| )${key}=(.*?)(?= \\w+=|$)`).exec(facts)?.[1];
    calls.push({
      tool: tool!,
      args,
      via: "shim",
      pid: fact("pid"),
      ppid: fact("ppid"),
      cwd: fact("cwd"),
      exec: fact("exec"),
      detail: `shim: ${line}`,
    });
  }
  for (const line of readFileSync(SPAWN_LOG, "utf8")
    .split("\n")
    .filter(Boolean)) {
    let s: { file: string; args: string[]; cwd?: string };
    try {
      s = JSON.parse(line) as typeof s;
    } catch {
      continue;
    }
    spawns.push({ path: s.file, args: s.args });
    const file = s.file.split("/").pop()!;
    const args = s.args.join(" ");
    const tool =
      BACKEND_PROGRAM.test(file) || TOOLCHAIN_PROGRAM.test(file)
        ? file
        : s.args.some((a) => BACKEND_ARGUMENT.test(a))
          ? /quint/i.test(args)
            ? "quint"
            : "java"
          : null;
    if (tool)
      calls.push({
        tool,
        args: s.args,
        via: "spawn",
        cwd: s.cwd,
        detail: `spawn: ${file} ${s.args.slice(0, 3).join(" ")}`.trim(),
      });
  }
  return { calls, spawns };
}

/** rustc options that take their value as the next argument. */
const RUSTC_VALUE_OPTION = new Set([
  "--crate-name",
  "--crate-type",
  "--print",
  "--edition",
  "--target",
  "--cfg",
  "--check-cfg",
  "-C",
  "--codegen",
  "-Z",
  "-W",
  "--warn",
  "-A",
  "--allow",
  "-D",
  "--deny",
  "-F",
  "--forbid",
  "--force-warn",
  "--cap-lints",
  "-L",
  "-l",
  "--extern",
  "--sysroot",
  "--error-format",
  "--json",
  "--emit",
  "-o",
  "--out-dir",
  "--explain",
]);

/**
 * A rustc call that only reads the compiler's metadata: its version
 * (`-vV`, `-V`, `--version`) or `--print` queries, with no input but stdin
 * (`-`) and nothing compiled or written (`--emit`, `-o`, `--out-dir`;
 * `--crate-type` only beside `--print`).
 */
export function rustcMetadataQuery(args: string[]) {
  if (args.length === 1 && ["-vV", "-V", "--version"].includes(args[0]!))
    return true;
  let prints = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const name = a.startsWith("--") ? a.split("=")[0]! : a;
    if (["--emit", "-o", "--out-dir"].includes(name) || /^-o./.test(a))
      return false;
    if (name === "--print") prints = true;
    if (RUSTC_VALUE_OPTION.has(a)) i++;
    else if (a !== "-" && !a.startsWith("-")) return false;
  }
  return prints;
}

/**
 * The calls that make up Pymtheg's Cargo dependency fetch for an untrusted
 * Rust project: `cargo fetch` or `cargo generate-lockfile` run in a temp copy
 * outside every checkout, and the rustc metadata queries Cargo itself makes
 * of the user's rustc as their child, also outside every checkout. Any other
 * cargo or rustc call (one Pymtheg starts itself, another subcommand, a rustc
 * that compiles or writes, or one run in or from a checkout) stays a
 * toolchain process.
 */
export function dependencyFetchCalls(calls: Call[], checkouts: string[]) {
  const outside = (path: string | undefined) =>
    typeof path === "string" &&
    path.startsWith("/") &&
    !checkouts.some((c) => path === c || path.startsWith(c + "/"));
  const isFetch = (c: Call) =>
    c.tool === "cargo" &&
    ["fetch", "generate-lockfile"].includes(c.args?.[0] as string) &&
    outside(c.cwd) &&
    (c.via !== "shim" || outside(c.exec));
  const fetches = calls.filter(isFetch);
  const fetchPids = new Set(
    fetches.filter((c) => c.via === "shim").map((c) => c.pid),
  );
  const queries = calls.filter(
    (c) =>
      c.via === "shim" &&
      c.tool === "rustc" &&
      rustcMetadataQuery(c.args) &&
      fetchPids.has(c.ppid) &&
      outside(c.cwd) &&
      outside(c.exec),
  );
  return new Set([...fetches, ...queries]);
}
