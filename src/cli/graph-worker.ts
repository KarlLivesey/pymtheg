// SPDX-License-Identifier: MIT
// C-50: the protocol of the worker thread that runs one CLI graph command
// (its entry is graph-worker-main.ts). The store is opened, written and
// closed here, so only the response crosses to the main thread.
//
// Cancellation has the shape of C-48's MCP graph worker. Memory shared with
// the coordinator (graph-runner.ts) holds a cancel flag and the section the
// worker is in: the graph command itself, or a language module's
// synchronous code. The coordinator sets the flag and then reads the
// section; the worker sets the section and then reads the flag (both
// sequentially consistent), so one of them always sees the other. Inside a
// module the coordinator terminates the worker; anywhere else it sends a
// `cancel` message, which aborts the command at its next checkpoint, as a
// signal on the main thread did before.
import { parentPort } from "node:worker_threads";
import { useChildGroups } from "../backends/child-groups.js";
import { waitForWriteLocks } from "../storage/write-lock.js";
import {
  executeGraph,
  type GraphExecutionOptions,
  type GraphRequest,
  type GraphProgress,
} from "../graph/commands.js";
import type { DependencyGap } from "../project/dependencies.js";

import { CONTROL, SECTION } from "./graph-control.js";

export { CONTROL, controlLength, SECTION } from "./graph-control.js";

export interface GraphWorkerData {
  request: GraphRequest;
  control: SharedArrayBuffer;
  childGroups: SharedArrayBuffer;
  progress: "all" | "tenths" | "none";
  /** The coordinator settles packages that are not downloaded. */
  settles: boolean;
}

/** The messages a graph worker posts to its coordinator. */
export type GraphWorkerMessage =
  | { kind: "progress"; progress: GraphProgress }
  | { kind: "dependencies"; root: string; gaps: readonly DependencyGap[] }
  | { kind: "result"; response: Awaited<ReturnType<typeof executeGraph>> }
  | { kind: "error"; message: string; cancelled: boolean };

export type Settle = NonNullable<GraphExecutionOptions["settleDependencies"]>;
type Settled = Awaited<ReturnType<Settle>>;
/** What the coordinator sends: `answers` settles `dependencies`. */
export type GraphCoordinatorMessage =
  | { kind: "cancel" }
  | ({ kind: "answers" } & Settled)
  | { kind: "answers"; error: string };

/** Only send the events the coordinator will use. Each phase and module
 * has its own count, and a new worker starts with no lines shown. */
function progressReporter(
  interval: GraphWorkerData["progress"],
  post: (message: GraphWorkerMessage) => void,
): GraphExecutionOptions["progress"] {
  if (interval === "none") return undefined;
  const send = (progress: GraphProgress) =>
    post({ kind: "progress", progress });
  if (interval === "all") return send;
  const shown = new Map<string, number>();
  return (progress) => {
    const key = `${progress.phase} ${progress.module ?? ""}`;
    const tenth = progress.total
      ? Math.floor((progress.done * 10) / progress.total)
      : 10;
    if (shown.get(key) === tenth) return;
    shown.set(key, tenth);
    send(progress);
  };
}

/**
 * Runs `request` with `options` and posts progress and the response. Test
 * workers call it with their own options (a registry whose module cannot
 * finish), so the protocol is the production one.
 */
export async function serveGraphRequest(
  request: GraphRequest,
  control: SharedArrayBuffer,
  options: Omit<
    GraphExecutionOptions,
    "progress" | "signal" | "onModuleCall"
  > = {},
  childGroups?: SharedArrayBuffer,
  progress: GraphWorkerData["progress"] = "all",
  settles = false,
): Promise<void> {
  // Child process groups go into the coordinator's registry (C-54), so the
  // coordinator can kill them after terminating this worker.
  useChildGroups(childGroups);
  const shared = new Int32Array(control);
  const cancel = new AbortController();
  const post = (message: GraphWorkerMessage) =>
    parentPort!.postMessage(message);
  let settled: ((message: GraphCoordinatorMessage) => void) | undefined;
  const onMessage = (message: GraphCoordinatorMessage) => {
    if (message.kind === "cancel") cancel.abort();
    // A cancel ends the wait for the answers too.
    settled?.(message);
  };
  // Only the coordinator's thread can ask on the terminal.
  const settleDependencies: Settle = async (root, gaps) => {
    const answered = new Promise<GraphCoordinatorMessage>(
      (resolve) => (settled = resolve),
    );
    parentPort!.ref();
    post({ kind: "dependencies", root, gaps });
    const message = await answered;
    parentPort!.unref();
    cancel.signal.throwIfAborted();
    if ("error" in message) throw Error(message.error);
    if (message.kind === "cancel") throw Error("Cancelled");
    return message;
  };
  parentPort!.on("message", onMessage);
  // Listening alone does not keep this thread: a command that waits for
  // something that can no longer come ends it, and the coordinator says so.
  parentPort!.unref();
  // C-50 review: every checkpoint of the command (each abort check) also
  // reads the cancel flag the coordinator sets before it sends `cancel`, as
  // the MCP worker does. Synchronous work does not let this thread read the
  // message, so once the flag is set no later checkpoint passes.
  const flagged = () => {
    if (Atomics.load(shared, CONTROL.cancel) === 1 && !cancel.signal.aborted)
      cancel.abort();
  };
  const check = cancel.signal.throwIfAborted.bind(cancel.signal);
  cancel.signal.throwIfAborted = () => {
    flagged();
    check();
  };
  // A write waits for another writer's lock with no deadline, waking at
  // once when the coordinator sets the cancel flag.
  const previousWait = waitForWriteLocks({
    check: () => cancel.signal.throwIfAborted(),
    pause: (ms) => void Atomics.wait(shared, CONTROL.cancel, 0, ms),
  });
  try {
    const response = await executeGraph(request, {
      ...options,
      ...(settles && { settleDependencies }),
      signal: cancel.signal,
      progress: progressReporter(progress, post),
      // Only a module's synchronous call is the module section: while its
      // promise is awaited ("awaiting"), the abort signal reaches the module
      // (Rust's phase worker, a toolchain's processes), so a cancel there is
      // cooperative.
      onModuleCall: (inside) => {
        Atomics.store(
          shared,
          CONTROL.section,
          inside === true ? SECTION.module : SECTION.core,
        );
        // C-50 review: entering module code (a call, or a stretch the module
        // marks while its promise is awaited) re-reads the flag after the
        // section is set, and refuses once it is set. A cancel taken
        // cooperatively in the awaited call's unmarked code must not then
        // let the module run a whole marked stretch: the coordinator saw the
        // section as not the module's and will not terminate it.
        if (inside === true) cancel.signal.throwIfAborted();
      },
    });
    // The last checkpoint. A stop set before here answers as cancelled,
    // unless it is an index whose completion is already written: the index
    // is complete, so that is its answer, and the CLI says the stop came
    // after it (C-50 review). A signal after this may still see the result.
    if (!(request.command === "index" && response.sync.complete))
      cancel.signal.throwIfAborted();
    post({ kind: "result", response });
  } catch (error) {
    post({
      kind: "error",
      message: error instanceof Error ? error.message : String(error),
      cancelled: cancel.signal.aborted,
    });
  } finally {
    waitForWriteLocks(previousWait);
    parentPort!.off("message", onMessage);
  }
}
