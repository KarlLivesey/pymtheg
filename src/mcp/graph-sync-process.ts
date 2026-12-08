// SPDX-License-Identifier: MIT
// The graph worker as a child process (graph-sync-process-main.ts), for
// auto-sync: a worker thread that ends leaves its heap pages in this
// process, while a process that exits gives its memory back. It speaks the
// worker's protocol over the IPC channel, with structured-clone
// serialization, and shares no memory with this process:
// - a cancel ends it, as a terminated worker thread is ended (graph-jobs.ts);
// - it reads auto-sync's notice count from a file (live-inventory.ts
//   `readNotices`), at the point a thread reads the shared counter;
// - it lists the toolchain process groups it starts in a file, and this
//   process kills what that file lists when it ends, however it ends (C-54).
// Ending it is SIGTERM, which it turns into an orderly exit, then SIGKILL
// after the cancel grace: it may be waiting on a write lock in synchronous
// code, where no signal handler runs.
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import { GRAPH_HEAP_MB } from "../graph/worker-heap.js";
import { killMirroredGroups } from "../backends/child-groups.js";
import type { ProcessClock } from "../backends/process.js";
import { storagePath } from "../storage/local.js";

/** The worker's handle as graph jobs use it: a thread's, or this one. */
export type JobWorker = Pick<
  Worker,
  "postMessage" | "terminate" | "on" | "stdout" | "stderr"
>;

export interface SyncProcessOptions {
  /** How long an ended process has to exit before it is killed. */
  clock: ProcessClock;
  graceMs: number;
  /** The Node executable (tests name one that does not start). */
  execPath?: string;
}

/** Starts the worker process for the project at `root`. Messages wait
 * until it says it is ready (`{ kind: "ready" }`, sent once it listens);
 * the handshake itself is not passed on. */
export function launchSyncProcess(
  root: string,
  options: SyncProcessOptions,
): JobWorker {
  // Its own file: no other sync process lists its groups there.
  const groupsFile = `${storagePath(root, "graphSyncGroups")}.${process.pid}.${randomUUID()}`;
  const child = fork(
    new URL("./graph-sync-process-main.js", import.meta.url),
    [groupsFile],
    {
      serialization: "advanced",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execArgv: [`--max-old-space-size=${GRAPH_HEAP_MB}`],
      ...(options.execPath ? { execPath: options.execPath } : {}),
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
  let settle!: (status: number) => void;
  const exited = new Promise<number>((resolve) => (settle = resolve));
  let ended = false;
  const end = (status: number) => {
    if (ended) return;
    ended = true;
    // Whatever it started and did not end is ended here (C-54).
    killMirroredGroups(groupsFile);
    events.emit("exit", status);
    settle(status);
  };
  child.on("exit", (code, signal) =>
    end(code ?? (signal === "SIGTERM" ? 143 : 137)),
  );
  child.on("error", (error) => {
    events.emit("error", error);
    // A process that never started sends no exit of its own.
    if (child.pid === undefined) end(1);
  });
  const handle = Object.assign(events, {
    postMessage: (message: unknown) => {
      if (ready) send(message);
      else waiting.push(message);
    },
    terminate: async () => {
      if (!ended) {
        child.kill("SIGTERM");
        const timer = options.clock.schedule(
          () => child.kill("SIGKILL"),
          options.graceMs,
        );
        await exited;
        options.clock.cancel(timer);
      }
      return exited;
    },
    stdout: child.stdout,
    stderr: child.stderr,
  });
  // The same surface graph jobs use of a Worker, not the class itself.
  return handle as unknown as JobWorker;
}
