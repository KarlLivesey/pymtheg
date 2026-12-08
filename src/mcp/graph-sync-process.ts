// SPDX-License-Identifier: MIT
// The graph worker as a child process (graph-sync-process-main.ts), for
// auto-sync: a worker thread that ends leaves its heap pages in this
// process, while a process that exits gives its memory back. It speaks the
// worker's protocol over the IPC channel, with structured-clone
// serialization, and shares no memory with this process: a cancel ends it,
// as a terminated worker thread is ended (graph-jobs.ts). It records the
// toolchain process groups it starts in its own registry and kills them
// when it ends in order: on SIGTERM, or when this process goes (C-54).
import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import { GRAPH_HEAP_MB } from "../graph/worker-heap.js";

/** The worker's handle as graph jobs use it: a thread's, or this one. */
export type JobWorker = Pick<
  Worker,
  "postMessage" | "terminate" | "on" | "stdout" | "stderr"
>;

/** Starts the worker process. Messages wait until it says it is ready
 * (`{ kind: "ready" }`, sent once it listens); the handshake itself is not
 * passed on. */
export function launchSyncProcess(): JobWorker {
  const child = fork(
    new URL("./graph-sync-process-main.js", import.meta.url),
    [],
    {
      serialization: "advanced",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execArgv: [`--max-old-space-size=${GRAPH_HEAP_MB}`],
    },
  );
  const events = new EventEmitter();
  let ready = false;
  const waiting: unknown[] = [];
  const send = (message: unknown) => {
    // A message to a process that has gone is dropped: its exit answers.
    if (child.connected) child.send(message as never);
  };
  child.on("message", (message: { kind?: string }) => {
    if (!ready && message.kind === "ready") {
      ready = true;
      for (const queued of waiting.splice(0)) send(queued);
      return;
    }
    events.emit("message", message);
  });
  child.on("error", (error) => events.emit("error", error));
  const exited = new Promise<number>((resolve) =>
    child.on("exit", (code, signal) => {
      const status = code ?? (signal === "SIGTERM" ? 143 : 1);
      events.emit("exit", status);
      resolve(status);
    }),
  );
  const handle = Object.assign(events, {
    postMessage: (message: unknown) => {
      if (ready) send(message);
      else waiting.push(message);
    },
    terminate: async () => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGTERM");
      return exited;
    },
    stdout: child.stdout,
    stderr: child.stderr,
  });
  // The same surface graph jobs use of a Worker, not the class itself.
  return handle as unknown as JobWorker;
}
