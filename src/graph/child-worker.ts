// SPDX-License-Identifier: MIT
// One worker process of an index: a parallel TypeScript analysis's
// (analysis-worker.ts) or a parse pool's (parse-worker.ts). It is started as the leader of its own process group and recorded in
// this thread's registry of child process groups (C-54), so a cancel, a
// timeout or this process's exit kills it, and forgotten once it has exited.
// Its heap is capped (`--max-old-space-size`): a child that runs past the
// cap ends alone and gives its memory back, where a worker thread that runs
// out of memory can end the whole process, and one that ends leaves its heap's
// pages with the process.
import { fork, type ChildProcess } from "node:child_process";
import {
  forgetChildGroup,
  killGroup,
  recordChildGroup,
} from "../backends/child-groups.js";

export interface ChildWorker {
  /** Sends a message, unless the child has gone (its exit answers); `sent`
   * is called once it is written, and may not be if the child ends first. */
  send(message: unknown, sent?: () => void): void;
  /** Kills the child's process group (tests: or only stops it). */
  kill(signal?: "SIGSTOP"): void;
}

/**
 * Starts a child running `script` with `args` on its command line and a heap
 * of `heapMb`. `exit` is called once, however it ends.
 */
export function startChildWorker(
  script: URL,
  args: readonly string[],
  heapMb: number,
  on: {
    message: (message: unknown) => void;
    exit: (code: number | null, signal: NodeJS.Signals | null) => void;
  },
): ChildWorker {
  const child: ChildProcess = fork(script, [...args], {
    serialization: "advanced",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    execArgv: [`--max-old-space-size=${heapMb}`],
    // A group of its own, which a kill reaches whole (none on Windows,
    // where a detached child would open a console).
    detached: process.platform !== "win32",
  });
  const pid = child.pid;
  const slot = pid === undefined ? -1 : recordChildGroup(pid);
  const kill = (signal?: "SIGSTOP") => {
    if (pid !== undefined) killGroup(pid, signal);
  };
  if (slot === "full") {
    kill();
    throw Error(
      "Too many child processes are running to start an index worker",
    );
  }
  let ended = false;
  const end = (code: number | null, signal: NodeJS.Signals | null) => {
    if (ended) return;
    ended = true;
    on.exit(code, signal);
  };
  // Node lets go of the channel once a large message is written: a child that
  // is seen to end before its channel does would then leave this process with
  // nothing to wait for, and it would end without the rest.
  child.channel?.ref();
  child.on("message", on.message);
  // Its group is gone once the process is; it has ended once its channel
  // is closed too, so every message it sent has been received first.
  child.once("exit", () => {
    if (pid !== undefined) forgetChildGroup(slot, pid);
  });
  child.once("close", end);
  // A child that never started sends no exit of its own.
  child.on("error", () => {
    if (pid === undefined) end(1, null);
  });
  return {
    // Nothing is handed to a child that has exited: it would never answer.
    send: (message, sent) => {
      if (child.connected && child.exitCode === null && !child.signalCode)
        child.send(message as never, sent && (() => sent()));
    },
    kill,
  };
}
