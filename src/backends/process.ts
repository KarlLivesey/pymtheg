// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
import { constants, setPriority } from "node:os";
import { StringDecoder } from "node:string_decoder";
import {
  CHILD_GROUP_SLOTS,
  forgetChildGroup,
  recordChildGroup,
  isProcessId,
} from "./child-groups.js";
import { guardGroup } from "./process-guard.js";
export interface ProcessClock {
  schedule(callback: () => void, milliseconds: number): unknown;
  cancel(handle: unknown): void;
}
/** Real time: the clock every process run uses unless one is given. */
export const systemClock: ProcessClock = {
  schedule: (callback, milliseconds) => setTimeout(callback, milliseconds),
  cancel: (handle) => clearTimeout(handle as NodeJS.Timeout),
};
export interface ProcessResult {
  kind: "exited" | "spawn_failed" | "timed_out" | "cancelled" | "output_limit";
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  cleanup: string;
}
export async function runProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    /**
     * A hang backstop that ends the run as `timed_out`. Omitted, the run
     * ends only when the process does or `signal` aborts, so its result
     * never depends on how fast the machine is.
     */
    timeoutMs?: number;
    signal?: AbortSignal;
    maxBytes?: number;
    env?: NodeJS.ProcessEnv;
    clock?: ProcessClock;
    onStdout?: (text: string) => void;
    /** Told the process's id once it runs. */
    onStart?: (pid: number) => void;
    /** For a tool that works for long: its group ends with this process also
     * when that is killed hard (process-guard.ts). */
    guarded?: boolean;
    /** It and what it starts stand back for other work. */
    lowPriority?: boolean;
    input?: string;
  },
): Promise<ProcessResult> {
  const start = performance.now();
  const clock = options.clock ?? systemClock;
  return await new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    let kind: ProcessResult["kind"] = "exited",
      stdout = "",
      stderr = "",
      bytes = 0,
      done = false,
      killTimer: unknown = null,
      finishTimer: unknown = null,
      // The leader exited and its grace ended: the outcome stands, and a
      // later abort or timeout does not change it.
      settled = false,
      // The group's slot in the server's registry (child-groups.ts).
      slot = -1,
      unguard: (() => Promise<void>) | undefined;
    const outDecoder = new StringDecoder("utf8"),
      errDecoder = new StringDecoder("utf8");
    const max = options.maxBytes ?? 1024 * 1024;
    const kill = (signal: NodeJS.Signals): void => {
      try {
        // The child's process group; Windows has none, so the process.
        if (isProcessId(child.pid))
          process.kill(
            process.platform === "win32" ? child.pid : -child.pid,
            signal,
          );
      } catch {
        /* already gone */
      }
    };
    const stop = (reason: ProcessResult["kind"]): void => {
      if (kind === "exited" && !(settled && reason !== "output_limit"))
        kind = reason;
      kill("SIGTERM");
      if (!killTimer) killTimer = clock.schedule(() => kill("SIGKILL"), 100);
    };
    const abort = (): void => stop("cancelled");
    const finish = (code: number | null, signal: string | null): void => {
      if (done) return;
      done = true;
      if (timer !== null) clock.cancel(timer);
      if (killTimer) clock.cancel(killTimer);
      if (finishTimer) clock.cancel(finishTimer);
      options.signal?.removeEventListener("abort", abort);
      kill("SIGKILL");
      if (child.pid) forgetChildGroup(slot, child.pid);
      child.stdout?.destroy();
      child.stderr?.destroy();
      stdout += outDecoder.end();
      stderr += errDecoder.end();
      const ended: ProcessResult = {
        kind,
        code,
        signal,
        stdout,
        stderr,
        elapsedMs: performance.now() - start,
        cleanup:
          "Owned process group sent SIGKILL; leader reaped; orphan descendant reaping belongs to OS",
      };
      if (unguard) void unguard().then(() => resolve(ended));
      else resolve(ended);
    };
    const timer =
      options.timeoutMs === undefined
        ? null
        : clock.schedule(() => stop("timed_out"), options.timeoutMs);
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        detached: true,
        stdio: [
          options.input === undefined ? "ignore" : "pipe",
          "pipe",
          "pipe",
        ],
        shell: false,
      });
    } catch (e) {
      if (timer !== null) clock.cancel(timer);
      resolve({
        kind: "spawn_failed",
        code: null,
        signal: null,
        stdout: "",
        stderr: String(e),
        elapsedMs: performance.now() - start,
        cleanup: "not spawned",
      });
      return;
    }
    // Recorded at once, so the server can kill the group even if this
    // thread never runs again (a terminated worker).
    if (child.pid) {
      const recorded = recordChildGroup(child.pid);
      if (recorded === "full") {
        // Never run a child the owner could not kill: refused, and said so.
        kind = "spawn_failed";
        stderr += `the child-process registry is full (${CHILD_GROUP_SLOTS} live process groups); ${command} was not run`;
        kill("SIGKILL");
      } else {
        slot = recorded;
        if (options.guarded) unguard = guardGroup(child.pid);
        if (options.lowPriority) standBack(child.pid);
        options.onStart?.(child.pid);
      }
    }
    if (options.input !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        /* Early child exit is classified by exit/output. */
      });
      child.stdin.end(options.input);
    }
    const capture = (chunk: Buffer, which: "stdout" | "stderr"): void => {
      bytes += chunk.length;
      if (bytes > max) {
        stop("output_limit");
        return;
      }
      if (which === "stdout") {
        const text = outDecoder.write(chunk);
        stdout += text;
        if (text) options.onStdout?.(text);
      } else stderr += errDecoder.write(chunk);
    };
    child.stdout?.on("data", (x: Buffer) => capture(x, "stdout"));
    child.stderr?.on("data", (x: Buffer) => capture(x, "stderr"));
    child.on("error", (e) => {
      kind = "spawn_failed";
      stderr += String(e);
      finish(null, null);
    });
    // exit is separate from close: a descendant may retain inherited pipes.
    child.on("exit", (code, signal) => {
      kill("SIGTERM");
      // `close` (both pipes closed) normally finishes the run. The grace
      // bounds a descendant that keeps them open; when it ends, the outcome
      // is the leader's exit, and one more turn of the event loop first
      // reads what the exited process wrote, all of it already in the
      // pipes: after a stall the expired timer runs before the poll that
      // reads them, and the output would be lost (a result that depended on
      // machine speed). Only reading past the output limit still counts.
      finishTimer = clock.schedule(() => {
        settled = true;
        setImmediate(() => finish(code, signal));
      }, 120);
    });
    child.on("close", (code, signal) => finish(code, signal));
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
  });
}

/** At once after its start, so that all it starts itself is the same. */
function standBack(pid: number): void {
  try {
    setPriority(pid, constants.priority.PRIORITY_LOW);
  } catch {
    // Gone already, or not allowed here: it runs as any other.
  }
}
