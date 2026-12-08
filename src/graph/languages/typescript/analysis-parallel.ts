// SPDX-License-Identifier: MIT
// A full analysis with its project groups spread over worker threads.
// Groups are independent programs, so wall time approaches the slowest group
// instead of the sum. Each worker builds the same model from the snapshot
// (analysis-worker.ts); the coordinator keeps the serial analysis's state
// (`openAnalysis`) and applies each group's events as the serial loop would:
// - a valid, untied result is emitted as soon as it arrives, ordered by its
//   group's index then its place in the group, so nothing waits on a slow
//   group in memory;
// - every other event (a failed or tied result, a retraction, the files a
//   program loaded or asked for) is applied in group order, where a
//   retraction and its readers see exactly the groups before it.
// What a worker learns about the snapshot that the finished results record
// (files that failed with syntax errors, installed declarations it read) is
// merged before the results are finished.
import { cpus, freemem } from "node:os";
import { GRAPH_HEAP_MB as ANALYSIS_HEAP_MB } from "../../worker-heap.js";
import { Worker } from "node:worker_threads";
import type { AnalyzedFile, ContextFile } from "../../types.js";
import type { DependencyInputs } from "../../dependency-inputs.js";
import { groupName } from "./analysis-common.js";
import {
  openAnalysis,
  type ResultSink,
  type RunInputs,
} from "./analysis-run.js";
// Types only: the worker module runs only in a worker thread.
import type {
  GroupEvent,
  WorkerInput,
  WorkerMessage,
} from "./analysis-worker.js";
import type { ProjectModel } from "./project.js";
import type { SyntaxFailure } from "./project-syntax.js";

const MIB = 1024 * 1024;
/**
 * The most worker threads a parallel analysis may start: never more than
 * the CPUs or the groups. 1 runs the analysis in this thread, as before.
 * How many run is decided as they go (`runAnalysisInWorkers`): half of the
 * memory free at the start, over the largest heap a worker has reported,
 * so a laptop runs few and a server many, and neither swaps.
 */
export function analysisWorkers(groups: number, files: number): number {
  if (testOutOfMemoryGroup() !== undefined) return Math.min(2, groups);
  // Each worker builds the model again: worth it only for a larger project.
  if (groups < MIN_GROUPS || files < MIN_FILES) return 1;
  // Room for at least two workers of the smallest size seen.
  if (freemem() / 2 < 2 * MIN_WORKER_BYTES) return 1;
  // Each worker builds the whole model before its first group: past one
  // worker per FILES_PER_WORKER files, that costs more than it saves.
  const byWork = Math.max(2, Math.floor(files / FILES_PER_WORKER));
  // Half of the CPUs, as half of the free memory: the machine keeps the
  // rest. More workers only add model builds while the slowest group and
  // the store's writes set the time (swc: 64 workers, 1:30 and 58 GB).
  const byCpu = Math.max(1, Math.floor(cpus().length / 2));
  return Math.max(1, Math.min(byCpu, groups, byWork));
}
const FILES_PER_WORKER = 250;
/**
 * Tests only: a project group that runs out of memory in a capped worker
 * (`WorkerInput.outOfMemoryGroup`), with two workers capped at the least
 * heap a worker may have: the retry alone is shown without a large project.
 */
const testOutOfMemoryGroup = () =>
  process.env.PYMTHEG_TEST === "1"
    ? process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP
    : undefined;
/** The smallest heap a worker was measured to need (a small project's model and program). */
const MIN_WORKER_BYTES = 512 * MIB;
const MIN_GROUPS = 4;
const MIN_FILES = 500;
/** Room above the largest measured heap for each worker. */
const HEADROOM = 1.25;
/** The places in the workers' shared counter (`WorkerInput.counter`). */
export const NEXT_GROUP = 0;
export const ALLOWED_WORKERS = 1;
/** Room for every event of one group within its order key. */
const EVENTS_PER_GROUP = 2 ** 21;

export async function runAnalysisInWorkers(
  inputs: RunInputs,
  contexts: readonly ContextFile[],
  dependencies: DependencyInputs | undefined,
  model: ProjectModel,
  sink: ResultSink | undefined,
  workers: number,
  signal: AbortSignal | undefined,
): Promise<AnalyzedFile[]> {
  const analysis = openAnalysis(inputs, model, undefined, sink);
  const { run } = analysis;
  const groups = model.groups;
  /**
   * What each group still has to apply in group order, by group index: its
   * other events with their places, and the files its program loaded or
   * asked for. Results emitted on arrival are not kept here, so a slow
   * early group never holds back the later groups' results in memory.
   */
  const held = new Map<
    number,
    {
      readonly name: string;
      readonly events: [number, GroupEvent][];
      readonly loaded: string[] | undefined;
      readonly asked: string[] | undefined;
    }
  >();
  let next = 0;
  const applyInOrder = () => {
    for (let message = held.get(next); message; message = held.get(next)) {
      held.delete(next);
      const group = groups[next]!;
      if (groupName(group) !== message.name)
        throw Error(
          `A TypeScript analysis worker built a different project group ${next}`,
        );
      for (const [at, event] of message.events) {
        const order = next * EVENTS_PER_GROUP + at;
        if ("retract" in event) run.retract(...event.retract, order);
        else run.deliver(...event.deliver, order);
      }
      if (message.loaded) run.loadedBy.set(group, new Set(message.loaded));
      if (message.asked) run.askedBy.set(group, new Set(message.asked));
      next++;
    }
  };
  const emitsAtOnce = (event: GroupEvent) =>
    "deliver" in event &&
    !!sink &&
    event.deliver[1].status !== "failed" &&
    !model.ties.has(event.deliver[0]);
  const counter = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  const shared = new Int32Array(counter);
  Atomics.store(shared, ALLOWED_WORKERS, workers);
  const workerInput: Omit<
    WorkerInput,
    "id" | "slot" | "only" | "outOfMemoryGroup"
  > = {
    // A stored result is not an input of a full analysis.
    files: inputs.files.map((file) => ({ ...file, result: undefined! })),
    contexts: [...contexts],
    root: dependencies?.paths.root,
    counter,
    renamed: {
      fresh: model.fresh,
      renames: model.renames,
      renameErrors: model.renameErrors,
    },
  };
  const threads: Worker[] = [];
  const stop = () => {
    for (const thread of threads) void thread.terminate();
  };
  /** Half of the memory free at the start: the rest is for everything else. */
  const budget = freemem() / 2;
  /** The process's memory before any worker: what workers add is theirs. */
  const rssBefore = process.memoryUsage().rss;
  const outOfMemoryGroup = testOutOfMemoryGroup();
  /**
   * Each worker's heap: its share of the budget, but at least twice the
   * model's (this thread built the same model: its heap in use is that and
   * more) and at most the full heap. A group that needs more than its
   * worker's share is retried alone with the full heap once the other
   * workers have finished (`proceed`), so the workers' heaps together stay
   * within the budget whatever groups run at once.
   */
  const least = Math.ceil((2 * process.memoryUsage().heapUsed) / MIB);
  let cap = Math.min(
    ANALYSIS_HEAP_MB,
    outOfMemoryGroup !== undefined
      ? least
      : Math.max(least, Math.floor(budget / workers / MIB)),
  );
  /** Groups whose worker ran out of memory under the cap, to retry alone. */
  const retry: number[] = [];
  /** Groups whose results have arrived. */
  const arrived = new Set<number>();
  /** Workers that ran out of memory under the cap: their exit is no failure. */
  const lost = new Set<Worker>();
  /** The largest heap a worker has reported after a group. */
  let peak = 0;
  /** The largest heap of a built model, before any program. */
  let model0 = 0;
  /**
   * Workers this analysis may run: the budget over each worker's need, the
   * largest measured heap with headroom (until a group is measured, twice
   * the model's heap).
   */
  const wanted = () => {
    // What the workers cost the process, each: its isolate, code and
    // native memory too, which a worker's own heap figure leaves out.
    const perWorker = threads.length
      ? Math.max(0, process.memoryUsage().rss - rssBefore) / threads.length
      : 0;
    // Until a group is measured, at least twice the model's heap: a
    // worker's programs come on top of its model.
    const need = Math.max(peak, perWorker, peak ? 0 : model0 * 2) * HEADROOM;
    return need === 0
      ? 1
      : Math.max(1, Math.min(workers, Math.floor(budget / need)));
  };

  /** Workers not yet exited. */
  const running = new Set<Worker>();
  let settle: { resolve: () => void; reject: (error: Error) => void };
  const finished = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  let failed = false;
  const fail = (error: Error) => {
    if (failed) return;
    failed = true;
    settle.reject(error);
    stop();
  };
  /** What a worker added to its syntax failures and dependency inputs,
   * sent with each group and when it finishes. */
  const merge = (
    added: Extract<WorkerMessage, { kind: "done" }>["added"],
    refreshed = false,
  ) => {
    for (const [path, failure] of added.syntaxFailures)
      if (!model.syntaxFailures.has(path))
        model.syntaxFailures.set(path, failure as SyntaxFailure);
    if (!dependencies) return;
    for (const [key, value] of added.used)
      if (!dependencies.used.has(key))
        dependencies.used.set(key, value as never);
    // Every installed path a worker probed is an input of the run.
    for (const [path, entry] of added.entries)
      if (!dependencies.entries.has(path))
        dependencies.entries.set(path, entry as never);
    if (refreshed) dependencies.refreshed = true;
  };
  /** Workers that have not yet built their model: their cost is not yet seen. */
  let starting = 0;
  /**
   * Workers that have not yet finished a group. A model is a fraction of
   * what a worker holds once its programs are built (microsoft/TypeScript:
   * a 0.3 GiB model, a 4.9 GiB group), so a cost measured before every
   * running worker has finished a group says too little to add workers on.
   */
  const unmeasured = new Set<Worker>();
  /** The worker asked to stop and not yet exited, if any. */
  let stopping: Worker | undefined;
  /**
   * Past the budget (a later group needing more than the earlier ones
   * measured), the most recently started worker still running takes no
   * further group, one at a time, each once the one before has exited and
   * freed its heap; the first worker always runs on. No worker is added
   * after that.
   */
  const shrink = () => {
    if (stopping || process.memoryUsage().rss - rssBefore <= budget) return;
    const allowed = Atomics.load(shared, ALLOWED_WORKERS);
    for (let id = Math.min(allowed, threads.length) - 1; id > 0; id--)
      if (running.has(threads[id]!)) {
        stopping = threads[id];
        Atomics.store(shared, ALLOWED_WORKERS, id);
        return;
      }
  };
  /**
   * Adds a worker while the measured costs fit the budget and groups
   * remain, one at a time: never while a worker is still building its model
   * or has not yet finished a group, so each addition rests on the costs of
   * workers already running their programs (adding many at once on a
   * model's cost alone ran 15 workers in 11 GiB against a 6 GiB budget).
   * Called when a worker has built its model and after each group.
   */
  const grow = () => {
    if (starting || unmeasured.size) return;
    const target = wanted();
    if (
      !failed &&
      // A group message queued before a cancellation starts no worker.
      !signal?.aborted &&
      threads.length < target &&
      threads.length < Atomics.load(shared, ALLOWED_WORKERS) &&
      Atomics.load(shared, NEXT_GROUP) < groups.length
    )
      spawn();
  };
  /**
   * Starts a worker: one taking groups from the counter, under the cap, or
   * (`only`) one analysing a single retried group alone, with the full heap.
   * `id` replaces the worker's place (a worker started after every other
   * ran out of memory takes the first place, which is never asked to stop).
   */
  const spawn = ({ only, id }: { only?: number; id?: number } = {}) => {
    const slot = new Int32Array(
      new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
    );
    const limit = only === undefined ? cap : ANALYSIS_HEAP_MB;
    let ready = false;
    const thread = new Worker(
      new URL("./analysis-worker.js", import.meta.url),
      {
        workerData: {
          ...workerInput,
          id: id ?? threads.length,
          slot: slot.buffer,
          ...(only !== undefined ? { only } : {}),
          ...(outOfMemoryGroup !== undefined && limit < ANALYSIS_HEAP_MB
            ? { outOfMemoryGroup }
            : {}),
        } satisfies WorkerInput,
        resourceLimits: { maxOldGenerationSizeMb: limit },
      },
    );
    threads.push(thread);
    running.add(thread);
    unmeasured.add(thread);
    starting++;
    thread.on("message", (message: WorkerMessage) => {
      try {
        if (message.kind === "done")
          return merge(message.added, message.refreshed);
        if (message.kind === "ready") {
          model0 = Math.max(model0, message.heap);
          ready = true;
          starting--;
          // Its cost is seen once it has finished a group (`grow`).
          grow();
          return;
        }
        peak = Math.max(peak, message.heap);
        unmeasured.delete(thread);
        arrived.add(message.index);
        merge(message.added);
        {
          const rest: [number, GroupEvent][] = [];
          message.events.forEach((event, at) => {
            if (emitsAtOnce(event) && "deliver" in event)
              run.deliver(
                ...event.deliver,
                message.index * EVENTS_PER_GROUP + at,
              );
            else rest.push([at, event]);
          });
          held.set(message.index, {
            name: message.name,
            events: rest,
            loaded: message.loaded,
            asked: message.asked,
          });
          applyInOrder();
          // A group's measured peak decides whether another worker fits,
          // or whether one must stop.
          shrink();
          grow();
        }
      } catch (error) {
        fail(error instanceof Error ? error : Error(String(error)));
      }
    });
    thread.on("error", (error: Error) => {
      // Out of memory under the cap: the group it was on is retried alone.
      if (
        (error as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY" &&
        limit < ANALYSIS_HEAP_MB
      ) {
        lost.add(thread);
        if (!ready) starting--;
        const index = Atomics.load(slot, 0) - 1;
        if (index >= 0) retry.push(index);
        // Before any group: the model alone needs more than the cap.
        else cap = ANALYSIS_HEAP_MB;
        return;
      }
      fail(error);
    });
    thread.on("exit", (code) => {
      running.delete(thread);
      unmeasured.delete(thread);
      if (stopping === thread) stopping = undefined;
      if (code !== 0 && !lost.has(thread))
        fail(Error(`A TypeScript analysis worker exited with code ${code}`));
      else if (running.size === 0) proceed();
      else grow();
    });
  };
  /**
   * With no worker running: groups the counter still holds (every worker
   * that took them ran out of memory) go to a new worker; then each group
   * retried, alone, one at a time, unless its results arrived after all;
   * then the analysis is done.
   */
  const proceed = () => {
    if (failed) return;
    if (Atomics.load(shared, NEXT_GROUP) < groups.length)
      return spawn({ id: 0 });
    while (retry.length && arrived.has(retry[0]!)) retry.shift();
    if (retry.length) return spawn({ only: retry.shift()! });
    settle.resolve();
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    spawn();
    await finished;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  signal?.throwIfAborted();
  if (next !== groups.length)
    throw Error("A parallel TypeScript analysis did not finish every group");
  return analysis.close();
}
