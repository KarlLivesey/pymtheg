// SPDX-License-Identifier: MIT
// Running one command: process groups, timeouts, peak memory and the PATH
// shim and spawn traces it leaves.

import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { BACKEND_ARGUMENT, BACKEND_PROGRAM, TOOLCHAIN_PROGRAM } from "./wording.mjs";
import { PROJECT, SHIM_LOG, SPAWN_LOG, baseEnv } from "./driver-env.mjs";

// ---------------------------------------------------------------- running

export function killGroup(child, signal) {
  // npx does not forward signals, so signal the whole process group, as a
  // terminal's Ctrl-C does.
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The child has already exited.
    }
  }
}

export function run(cmd, { cwd = PROJECT, timeoutMs = 900_000 } = {}) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn(cmd[0], cmd.slice(1), { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const out = [],
      err = [];
    let timedOut = false;
    const peak = watchMemory(child.pid);
    // A safety stop for a hung step, never a speed assertion.
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, "SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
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
function watchMemory(rootPid) {
  let peak = 0;
  const sample = () => {
    const children = new Map();
    for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        if (!children.has(ppid)) children.set(ppid, []);
        children.get(ppid).push(Number(pid));
      } catch {
        // The process exited while the table was read.
      }
    }
    const queue = [rootPid];
    while (queue.length) {
      const pid = queue.pop();
      try {
        const m = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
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
  const calls = [];
  const spawns = [];
  for (const line of readFileSync(SHIM_LOG, "utf8").split("\n").filter(Boolean)) calls.push({ tool: line.split(" ")[0], detail: `shim: ${line}` });
  for (const line of readFileSync(SPAWN_LOG, "utf8").split("\n").filter(Boolean)) {
    let s;
    try {
      s = JSON.parse(line);
    } catch {
      continue;
    }
    spawns.push({ path: s.file, args: s.args });
    const file = s.file.split("/").pop();
    const args = s.args.join(" ");
    const tool =
      BACKEND_PROGRAM.test(file) || TOOLCHAIN_PROGRAM.test(file)
        ? file
        : s.args.some((a) => BACKEND_ARGUMENT.test(a))
          ? /quint/i.test(args)
            ? "quint"
            : "java"
          : null;
    if (tool) calls.push({ tool, detail: `spawn: ${file} ${s.args.slice(0, 3).join(" ")}`.trim() });
  }
  return { calls, spawns };
}
