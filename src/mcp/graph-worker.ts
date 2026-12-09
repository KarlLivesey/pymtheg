// SPDX-License-Identifier: MIT
/**
 * C-48: the MCP server's graph worker. One worker lives for as long as the
 * server keeps it (see GraphJobs), runs one graph request at a time, and
 * keeps an IndexSession between requests: the language modules are loaded
 * once, and module state proved valid is reused (src/graph/session.ts).
 *
 * Cancellation uses memory shared with the parent (`workerData.control`):
 * a cancel flag, the section the worker is in, and a count of checkpoints.
 * A checkpoint is each point where the graph command checks its abort
 * signal: before each store call, before each language module call and at
 * each captured file. At a checkpoint the worker counts it and, if the flag
 * is set, aborts the request and answers `cancelled`; it then stays alive
 * with its session. While it is inside a language module's call (section
 * 1), or in a synchronous stretch the module marks after an await
 * (`synchronousStretch`, src/graph/sections.ts), it may pass no checkpoint
 * for long, so the parent terminates it there, as before C-48, and the
 * session ends with it, unless a toolchain process group is live: then the
 * cancel takes the grace path (graph-jobs.ts `cancel`). Run as a child
 * process (auto-sync, graph-sync-process.ts) it shares no memory with its
 * parent, and a cancel ends it.
 */
import { operationError } from "./operation-errors.js";
import { parentPort, workerData } from "node:worker_threads";
import { executeGraph, type GraphRequest } from "../graph/commands.js";
import {
  settleDependencies,
  type DownloadFailure,
} from "../project/dependency-answers.js";
import type { DependencyGap } from "../project/dependencies.js";
import { indexSession } from "../graph/session.js";
import {
  fixedSource,
  type InventorySnapshot,
} from "../graph/live-inventory.js";
import type { LanguageRegistry } from "../graph/registry.js";
import { agentLimits } from "./limits.js";
import { graphWork, resetGraphWork } from "../graph/work.js";
import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { CONTROL, SECTION } from "./graph-control.js";
import { useChildGroups } from "../backends/child-groups.js";
import { waitForWriteLocks } from "../storage/write-lock.js";
import * as graphView from "./graph-view.js";

export interface GraphWorkerOptions {
  /** Tests run the worker with their own modules. */
  registry?: LanguageRegistry;
  /** How it talks to its parent: the thread's port (default), or a child
   * process's channel (graph-sync-process.ts). */
  port?: GraphWorkerPort;
  /** The memory shared with its parent (default: `workerData`). */
  shared?: { control: SharedArrayBuffer; childGroups?: SharedArrayBuffer };
  /**
   * Auto-sync's worker: once idle after a sync, with a session that keeps
   * nothing, its modules warm up from the index it left (warm.ts). A
   * request that arrives meanwhile stops the warm-up and runs after it.
   */
  warm?: boolean;
  /**
   * The bound on a program its session may keep (KeptState.programBytes):
   * given only to the sync child process, which ends when idle. The MCP
   * server's worker keeps no program.
   */
  programBytes?: number;
}
/** The parent's end of the protocol, for a thread or a child process. */
export interface GraphWorkerPort {
  on: (listener: (message: unknown) => void) => void;
  post: (message: unknown) => void;
}
const isMessage = (
  message: unknown,
): message is GraphWorkerMessage | { kind: "abort" } =>
  typeof message === "object" &&
  message !== null &&
  "kind" in message &&
  (message.kind === "request" || message.kind === "abort");
const threadPort = (): GraphWorkerPort => ({
  on: (listener) => parentPort!.on("message", listener),
  post: (message) => parentPort!.postMessage(message),
});
/** A request from the parent. */
export interface GraphWorkerMessage {
  kind: "request";
  id: string;
  request: GraphRequest;
  /** Auto-sync: the tree as the server's live inventory captured it. */
  inventory?: WorkerInventory;
}
export interface WorkerInventory {
  snapshot: InventorySnapshot;
  /** The server's notice count, in shared memory. */
  counter: Int32Array;
  /** Where the server also writes it, for a worker run as a process. */
  noticesFile?: string;
}

class Cancelled extends Error {
  constructor() {
    super("Graph request cancelled");
  }
}

/**
 * A full collection, then this worker's live heap in bytes (V8's count of
 * bytes in use) and the heap it holds from the system. A size, not a time.
 */
function resting(): { liveBytes: number; heapBytes: number } {
  collect();
  const heap = getHeapStatistics();
  return {
    liveBytes: heap.used_heap_size + heap.external_memory,
    heapBytes: heap.total_heap_size,
  };
}
let collector: (() => void) | undefined;
function collect(): void {
  if (!collector) {
    // The worker runs without --expose-gc; this makes the collector
    // available to a context created after the flag is set.
    setFlagsFromString("--expose-gc");
    collector = runInNewContext("gc") as () => void;
  }
  collector();
}

export function serveGraphRequests(options: GraphWorkerOptions = {}): void {
  const data =
    options.shared ??
    (workerData as {
      control: SharedArrayBuffer;
      childGroups?: SharedArrayBuffer;
    });
  const port = options.port ?? threadPort();
  const control = new Int32Array(data.control);
  // C-54: every child process this worker starts is recorded in the
  // server's registry for it, so the server can kill it whatever this
  // thread does.
  useChildGroups(data.childGroups);
  // The running request's controller: a cancel that finds the worker
  // awaiting a child (its event loop free) aborts through it, so
  // runProcess kills the process groups it waits on and the command
  // unwinds; the worker answers `cancelled` and lives on.
  let current: AbortController | undefined;
  // The session collects when a module lets kept state go before a full
  // analysis, as this worker does after each job (`resting`).
  const session = indexSession({
    ...(options.registry ? { registry: options.registry } : {}),
    collect,
    ...(options.programBytes !== undefined
      ? { programBytes: options.programBytes }
      : {}),
  });
  let running = false;
  /** The warm-up running while the worker is idle, if one is. */
  let warming: { controller: AbortController; done: Promise<void> } | undefined;
  port.on((message) => {
    if (!isMessage(message)) return;
    if (message.kind === "abort") {
      if (current && !current.signal.aborted) current.abort(new Cancelled());
      return;
    }
    if (message.kind !== "request" || running) return;
    running = true;
    const start = () =>
      void run(message.id, message.request, message.inventory).finally(() => {
        running = false;
      });
    // The request waits only for the warm-up's next abort check.
    if (warming) {
      warming.controller.abort();
      void warming.done.then(start);
    } else start();
  });
  /** Warms the session from the index a sync left (see `warm`). */
  const warm = (
    id: string,
    root: string | undefined,
    inventory: WorkerInventory,
  ) => {
    const controller = new AbortController();
    const source = fixedSource(
      inventory.snapshot,
      inventory.counter,
      inventory.noticesFile,
    );
    // A change noticed in the tree stops it at its next check, before the
    // sync that follows the change is asked for.
    const signal = controller.signal;
    const check = signal.throwIfAborted.bind(signal);
    signal.throwIfAborted = () => {
      if (!signal.aborted && source.notices() !== inventory.snapshot.notices)
        controller.abort();
      check();
    };
    const done = executeGraph(
      { command: "sync", noSync: true, ...(root ? { root } : {}) },
      {
        inventory: source,
        signal,
        session,
        warm: true,
      },
    ).then(
      () => undefined,
      // A stopped or failed warm-up keeps nothing; the next sync runs as
      // it would have without it.
      () => undefined,
    );
    warming = { controller, done };
    void done.then(() => {
      if (warming?.controller === controller) warming = undefined;
      // What it keeps now, for the parent's bound on a resting worker,
      // unless a request has started meanwhile (its own report follows).
      if (!running) port.post({ kind: "memory", id, memory: resting() });
    });
  };
  async function run(
    id: string,
    request: GraphRequest,
    inventory: WorkerInventory | undefined,
  ): Promise<void> {
    // The work counters of this request alone (C-22 observations).
    resetGraphWork();
    const controller = new AbortController();
    current = controller;
    const signal = controller.signal;
    const check = signal.throwIfAborted.bind(signal);
    // Every abort check of the command is a checkpoint; the one that acts
    // on a cancel is reported with the answer.
    let abortedAt: number | undefined;
    signal.throwIfAborted = () => {
      const at = Atomics.add(control, CONTROL.checkpoints, 1) + 1;
      if (Atomics.load(control, CONTROL.cancel) === 1 && !signal.aborted) {
        abortedAt = at;
        controller.abort(new Cancelled());
      }
      check();
    };
    // A write waits for another writer's lock with no deadline, waking at
    // once when the server sets the cancel flag (a checkpoint only then).
    const previousWait = waitForWriteLocks({
      check: () => {
        if (Atomics.load(control, CONTROL.cancel) === 1)
          signal.throwIfAborted();
      },
      pause: (ms) => void Atomics.wait(control, CONTROL.cancel, 0, ms),
    });
    let answer: Record<string, unknown>;
    try {
      // graph index: packages that aren't downloaded get the answer the
      // call gave, else the remembered one, else the temp copy where there
      // is one; nothing is asked here. The index's own inventory finds them.
      let failures: DownloadFailure[] = [];
      const settle = async (
        root: string,
        gaps: readonly DependencyGap[],
      ): Promise<GraphRequest["dependencyAnswers"]> => {
        const settled = await settleDependencies(root, {
          gaps,
          given: request.dependencyAnswers,
          remember: request.rememberDependencies,
          write: (text) =>
            port.post({
              kind: "progress",
              id,
              progress: {
                phase: "download",
                done: 0,
                total: 0,
                path: text.trim().slice(-400),
              },
            }),
          signal,
        });
        failures = settled.failures;
        return settled.answers;
      };
      const response = await executeGraph(request, {
        ...(inventory
          ? {
              inventory: fixedSource(
                inventory.snapshot,
                inventory.counter,
                inventory.noticesFile,
              ),
            }
          : {}),
        settleDependencies: settle,
        signal,
        session,
        progress: (progress) => port.post({ kind: "progress", id, progress }),
        onModuleCall: (inside) => {
          Atomics.store(
            control,
            CONTROL.section,
            inside === true
              ? SECTION.module
              : inside === "awaiting"
                ? SECTION.awaiting
                : SECTION.core,
          );
          // C-50 review: entering module code (a call, or a stretch the
          // module marks while awaited) after a cancel is refused: the
          // server took that cancel while the section was not the module's
          // (the grace path), so it would not end a stretch begun now.
          if (inside === true) signal.throwIfAborted();
        },
      });
      for (const { language, directory, error } of failures)
        response.warnings.push({
          code: "dependency-download-failed",
          incomplete: true,
          message: `${language} in ${directory}: ${error}. Indexed with what is downloaded.`,
          files: [],
        });
      const view = graphView.createGraphView(response);
      if (graphView.bytes(view) > agentLimits.graphResultBytes)
        throw Error(
          "Compact result exceeds session retention. Narrow the selector, limit or depth; no complete answer is retained.",
        );
      answer = {
        kind: "result",
        id,
        view,
        session: { ...session.counts },
        work: { counts: graphWork.counts, stages: graphWork.stages },
      };
    } catch (error) {
      answer =
        signal.aborted && Object.is(error, signal.reason)
          ? { kind: "cancelled", id, abortedAt }
          : {
              kind: "error",
              id,
              error: operationError(
                error,
                "GRAPH_REQUEST_FAILED",
                request.root,
              ),
            };
    } finally {
      waitForWriteLocks(previousWait);
      Atomics.store(control, CONTROL.section, 0);
      current = undefined;
    }
    // The answer goes first: the collection below is off its path. Between
    // jobs the worker keeps only what its session keeps: the job's own
    // objects are released by then, and what is still alive is measured
    // and reported. The server holds the next request until that report
    // and ends a worker that keeps more than its bound (GraphJobs).
    port.post({ ...answer, memoryFollows: true });
    port.post({ kind: "memory", id, memory: resting() });
    if (
      options.warm &&
      inventory &&
      answer.kind === "result" &&
      session.kept.size === 0
    )
      warm(id, request.root, inventory);
  }
  port.post({ kind: "ready" });
}
