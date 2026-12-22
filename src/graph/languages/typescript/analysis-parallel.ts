// SPDX-License-Identifier: MIT
// A full analysis with its project groups spread over worker processes.
// Groups are independent programs, so wall time approaches the slowest group
// instead of the sum. Each worker builds the same model from the snapshot
// (analysis-worker.ts, a child process: child-worker.ts) and analyses
// the groups it is handed, under a heap cap; a group whose worker ends is
// retried alone. The coordinator keeps the serial analysis's state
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
import { cpus } from "node:os";
import { startChildWorker, type ChildWorker } from "../../child-worker.js";
import { usableMemory } from "../../usable-memory.js";
import { count } from "../../work.js";
import { GRAPH_HEAP_MB as ANALYSIS_HEAP_MB } from "../../worker-heap.js";
import type { AnalyzedFile, ContextFile } from "../../types.js";
import {
  mergeDependencyInputs,
  type DependencyInputs,
  type UsedInput,
} from "../../dependency-inputs.js";
import { groupName } from "./analysis-common.js";
import { operationalFailure } from "./analysis-results.js";
import {
  openAnalysis,
  type ResultSink,
  type RunInputs,
} from "./analysis-run.js";
// Types only: the worker module runs only in a worker process.
import type {
  CoordinatorMessage,
  GroupEvent,
  WorkerInput,
  WorkerMessage,
} from "./analysis-worker.js";
import type { ProjectGroup, ProjectModel } from "./project.js";
import type { SyntaxFailure } from "./project-syntax.js";

const MIB = 1024 * 1024;
/**
 * The most worker processes a parallel analysis may start: never more than
 * the CPUs or the groups. 1 runs the analysis in this thread, as before.
 * How many run is decided as they go (`runAnalysisInWorkers`): as many as
 * half of the memory free at the start holds, so a laptop runs few and a
 * server many, and neither swaps.
 */
export function analysisWorkers(
  groups: number,
  files: number,
  reserved = 0,
): number {
  const test = testHooks();
  if (Object.keys(test).length) return Math.min(2, groups);
  // Each worker builds the model again: worth it only for a larger project.
  if (groups < MIN_GROUPS || files < MIN_FILES) return 1;
  // Room for at least two workers of the smallest size seen.
  if (memoryBudget(reserved) < 2 * MIN_WORKER_BYTES) return 1;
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
/** Half of the memory usable now, `reserved` for other analyses left out. */
const memoryBudget = (reserved: number) =>
  Math.max(0, usableMemory() - reserved) / 2;
/**
 * Tests only, each with two workers: a project group that runs out of
 * memory in a worker capped at the least heap a worker may have
 * (`WorkerInput.outOfMemoryGroup`), so the retry alone is shown without a
 * large project; one whose worker, with the full heap, is killed on it
 * (`WorkerInput.crash`), also alone if asked; and one whose worker never
 * answers, having said its pid on a socket (`WorkerInput.hang`), so a
 * cancel is shown to end it. Or (`killStarting`) the second worker killed as
 * it starts, under a budget that holds two of the least heap.
 */
function testHooks(): Pick<WorkerInput, "outOfMemoryGroup" | "hang"> & {
  crash?: { group: string; alone: boolean };
  killStarting?: true;
} {
  if (process.env.PYMTHEG_TEST !== "1") return {};
  const group = process.env.PYMTHEG_TEST_TS_HANG_GROUP,
    socket = process.env.PYMTHEG_TEST_TS_HANG_SOCKET;
  const outOfMemoryGroup = process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP;
  const crash = process.env.PYMTHEG_TEST_TS_CRASH_GROUP;
  return {
    ...(outOfMemoryGroup ? { outOfMemoryGroup } : {}),
    ...(group && socket ? { hang: { group, socket } } : {}),
    ...(crash
      ? {
          crash: {
            group: crash,
            alone: process.env.PYMTHEG_TEST_TS_CRASH_ALONE === "1",
          },
        }
      : {}),
    ...(process.env.PYMTHEG_TEST_TS_KILL_STARTING === "1"
      ? { killStarting: true }
      : {}),
  };
}
/** The smallest heap a worker was measured to need (a small project's model and program). */
const MIN_WORKER_BYTES = 512 * MIB;
const MIN_GROUPS = 4;
const MIN_FILES = 500;
/** Room above the largest measured heap for each worker. */
const HEADROOM = 1.25;
/**
 * What a worker may hold beside its capped heap: code, stacks, young objects
 * and native memory. Node processes that filled a heap of 512 to 4096 MiB
 * held at most 100 MiB more.
 */
const OUTSIDE_HEAP_MB = 256;
/** A worker process as the coordinator follows it. */
interface Running {
  child: ChildWorker;
  /** Its place among the workers started: past `allowed`, it stops. */
  readonly id: number;
  /** The one group it analyses alone (a retried group), and whether it
   * was handed it. */
  readonly only: number | undefined;
  given: boolean;
  /** Its heap, in MiB. */
  readonly limit: number;
  /** The group it is analysing, if any. */
  group: number | undefined;
  /** Whether it has built its model. */
  ready: boolean;
  /** Its memory, as it last said. */
  rss: number;
}
/** The groups not yet handed out: `take` gives the index of the next one, in
 * the model's order or, asked for the largest, of the one with most source. */
function groupQueue(
  groups: readonly ProjectGroup[],
  files: RunInputs["files"],
): { left: number; take: (largest: boolean) => number } {
  const lengths = new Map(files.map((file) => [file.path, file.text.length]));
  const sizes = groups.map((group) =>
    group.roots.reduce(
      (sum, root) => sum + (lengths.get(root.slice(1)) ?? 0),
      0,
    ),
  );
  const inOrder = groups.map((_, at) => at);
  const bySize = [...inOrder].sort((a, b) => sizes[b]! - sizes[a]!);
  const taken = new Set<number>();
  const next = { order: 0, size: 0 };
  const queue = {
    left: groups.length,
    take(largest: boolean) {
      let index: number;
      do index = largest ? bySize[next.size++]! : inOrder[next.order++]!;
      while (taken.has(index));
      taken.add(index);
      queue.left--;
      return index;
    },
  };
  return queue;
}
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
  reserved = 0,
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
  const pending = new Map<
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
    for (
      let message = pending.get(next);
      message;
      message = pending.get(next)
    ) {
      pending.delete(next);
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
  const workerInput: WorkerInput = {
    // A stored result is not an input of a full analysis.
    files: inputs.files.map((file) => ({ ...file, result: undefined! })),
    contexts: [...contexts],
    root: dependencies?.paths.root,
    shared: {
      fresh: model.fresh,
      renames: model.renames,
      renameErrors: model.renameErrors,
      inferred: model.inferred,
    },
  };
  const test = testHooks();
  /** Every worker started, by its place (`id`). */
  const children: Running[] = [];
  /** Workers not yet exited. */
  const running = new Set<Running>();
  const stop = () => {
    for (const worker of running) worker.child.kill();
  };
  /**
   * Each worker's heap: its share of the budget, but at least twice the
   * model's (this thread built the same model: its heap in use is that and
   * more) and at most the full heap. A group that needs more than its
   * worker's share is retried alone with the full heap once the other
   * workers have finished (`proceed`), so the workers together stay within
   * the budget whatever groups run at once.
   */
  const least = Math.ceil((2 * process.memoryUsage().heapUsed) / MIB);
  const most = (limit: number) => (limit + OUTSIDE_HEAP_MB) * MIB;
  /** Half of the memory free at the start: the rest is for everything else. */
  const budget = test.killStarting ? 2 * most(least) : memoryBudget(reserved);
  const cap = Math.min(
    ANALYSIS_HEAP_MB,
    test.outOfMemoryGroup !== undefined || test.killStarting
      ? least
      : test.crash
        ? ANALYSIS_HEAP_MB
        : Math.max(least, Math.floor(budget / workers / MIB)),
  );
  /** The groups to hand out, and how many workers may take them: a worker
   * whose place is not below it is told to stop. */
  const queue = groupQueue(groups, inputs.files);
  let allowed = Infinity;
  /** Groups whose worker ended on them, to retry alone. */
  const retry: number[] = [];
  /** Groups whose results have arrived. */
  const arrived = new Set<number>();
  /** The largest heap a worker has reported after a group. */
  let peak = 0;
  /** The largest heap of a built model, before any program. */
  let model0 = 0;
  /** What the running workers hold, as each last said. */
  const inUse = () => {
    let total = 0;
    for (const worker of running) total += worker.rss;
    return total;
  };
  /**
   * What a worker needs: the largest measured heap with headroom (until a
   * group is measured, twice the model's heap; 0 before any model).
   */
  const need = () => {
    // What a worker costs, each: its heap, code and native memory too,
    // which a worker's own heap figure leaves out.
    let said = 0;
    for (const worker of running) if (worker.rss) said++;
    const perWorker = said ? inUse() / said : 0;
    // Until a group is measured, at least twice the model's heap: a
    // worker's programs come on top of its model.
    return Math.max(peak, perWorker, peak ? 0 : model0 * 2) * HEADROOM;
  };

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
  const merge = (added: Extract<WorkerMessage, { kind: "done" }>["added"]) => {
    for (const [path, failure] of added.syntaxFailures)
      if (!model.syntaxFailures.has(path))
        model.syntaxFailures.set(path, failure as SyntaxFailure);
    if (!dependencies) return;
    // Every installed path a worker probed is an input of the run.
    mergeDependencyInputs(
      dependencies,
      added.entries as [string, ContextFile][],
      added.used as [string, UsedInput][],
    );
    if (added.refreshed) dependencies.refreshed = true;
  };
  /** Workers that have not yet built their model. */
  let starting = 0;
  /**
   * Whether one ended before it had, most likely killed by the system for
   * its memory: no worker is added beside the others after that, and one
   * started once none is left runs alone, with the full heap.
   */
  let lost = false;
  /**
   * Workers that have not yet finished a group. A model is a fraction of
   * what a worker holds once its programs are built (microsoft/TypeScript:
   * a 0.3 GiB model, a 4.9 GiB group), so until then each counts as the
   * most its heap's cap lets it hold.
   */
  const unmeasured = new Set<Running>();
  /** The worker asked to stop and not yet exited, if any. */
  let stopping: Running | undefined;
  /**
   * Past the budget (a later group needing more than the earlier ones
   * measured), the most recently started worker still running takes no
   * further group, one at a time, each once the one before has exited and
   * freed its memory; the first worker always runs on. No worker is added
   * after that.
   */
  const shrink = () => {
    if (stopping || inUse() <= budget) return;
    for (let id = Math.min(allowed, children.length) - 1; id > 0; id--)
      if (running.has(children[id]!)) {
        stopping = children[id];
        allowed = id;
        return;
      }
  };
  /**
   * Whether the budget holds one more worker: at the most it may hold,
   * beside the most each unmeasured worker may and the need of the others.
   * With every worker measured, the measured need alone decides, for one
   * worker more (adding many at once on a model's cost ran 15 workers in
   * 11 GiB against a 6 GiB budget).
   */
  const fits = () => {
    const each = need();
    const started = children.length;
    if (started >= workers || (started + 1) * each > budget) return false;
    if (each && !unmeasured.size) return true;
    let held = most(cap) + (running.size - unmeasured.size) * each;
    for (const worker of unmeasured) held += most(worker.limit);
    return held <= budget;
  };
  /**
   * Adds workers while they fit the budget and there are more groups than
   * workers about to take one. Called at the start, when a worker has built
   * its model or ended, and after each group.
   */
  const grow = () => {
    while (
      !failed &&
      !lost &&
      // A group message queued before a cancellation starts no worker.
      !signal?.aborted &&
      children.length < allowed &&
      starting < queue.left &&
      fits()
    )
      spawn();
  };
  /** Hands a worker its next group, or tells it to stop: a worker past the
   * ones allowed, a retried group's worker once it is done, or none left. */
  const assign = (worker: Running) => {
    if (worker.group !== undefined) return;
    if (worker.only !== undefined && !worker.given) {
      worker.given = true;
      worker.group = worker.only;
    } else if (
      worker.only === undefined &&
      !failed &&
      !signal?.aborted &&
      worker.id < allowed &&
      queue.left
    )
      // The largest first, so the longest does not start last and run on
      // alone: only while the running workers' caps together fit the
      // budget, as the largest then run at once. A worker's first group is
      // the next in order, so its cost is soon seen (`fits`).
      worker.group = queue.take(
        !unmeasured.has(worker) && running.size * cap * MIB <= budget,
      );
    else return worker.child.send({ kind: "stop" });
    worker.child.send({ kind: "group", index: worker.group });
  };
  /**
   * Starts a worker: one taking groups as they are handed out, under the
   * cap, or with the full heap one that runs alone: for a single retried
   * group (`only`), or after a worker was `lost`. `id` replaces the worker's
   * place (one started after every other ended takes the first place, which
   * is never asked to stop).
   */
  const spawn = ({ only, id }: { only?: number; id?: number } = {}) => {
    const limit = only === undefined && !lost ? cap : ANALYSIS_HEAP_MB;
    count("analyze.typescript.workers");
    count("analyze.typescript.worker-heap-mb", limit);
    const worker: Running = {
      id: id ?? children.length,
      only,
      given: false,
      limit,
      group: undefined,
      ready: false,
      rss: 0,
      child: undefined!,
    };
    worker.child = startChildWorker(
      new URL("./analysis-worker.js", import.meta.url),
      [workerInput.root ?? ""],
      limit,
      {
        message: (message) => receive(worker, message as WorkerMessage),
        exit: (code, signal) => ended(worker, code, signal),
      },
    );
    children.push(worker);
    running.add(worker);
    unmeasured.add(worker);
    starting++;
    unfed.push(worker);
    if (!feeding) feed();
    if (test.killStarting && worker.id === 1) worker.child.kill();
  };
  /**
   * Sends the next worker its input, once the one before has read its own or
   * ended: each message is a copy of the whole snapshot, so this process
   * holds one at a time however many workers start at once.
   */
  const unfed: Running[] = [];
  let feeding: Running | undefined;
  const feed = () => {
    const worker = (feeding =
      failed || signal?.aborted ? undefined : unfed.shift());
    if (!worker) return;
    const { only, limit } = worker;
    const fed = () => {
      if (feeding === worker) feed();
    };
    worker.child.send(
      {
        kind: "input",
        input: {
          ...workerInput,
          ...(test.outOfMemoryGroup !== undefined && limit < ANALYSIS_HEAP_MB
            ? { outOfMemoryGroup: test.outOfMemoryGroup }
            : {}),
          ...(test.hang ? { hang: test.hang } : {}),
          ...(test.crash && (only === undefined || test.crash.alone)
            ? { crashGroup: test.crash.group }
            : {}),
        },
      } satisfies CoordinatorMessage,
      fed,
    );
  };
  const receive = (worker: Running, message: WorkerMessage) => {
    try {
      if (message.kind === "done") return merge(message.added);
      worker.rss = message.rss;
      if (message.kind === "ready") {
        model0 = Math.max(model0, message.heap);
        worker.ready = true;
        starting--;
        assign(worker);
        grow();
        return;
      }
      if (message.index !== worker.group)
        throw Error(
          `A TypeScript analysis worker answered for group ${message.index}, not the group it was given`,
        );
      worker.group = undefined;
      // A group retried after its result was sent after all is applied
      // once (a worker's results are all read before it counts as ended).
      if (arrived.has(message.index)) return assign(worker);
      peak = Math.max(peak, message.heap);
      unmeasured.delete(worker);
      arrived.add(message.index);
      merge(message.added);
      const rest: [number, GroupEvent][] = [];
      message.events.forEach((event, at) => {
        if (emitsAtOnce(event) && "deliver" in event)
          run.deliver(...event.deliver, message.index * EVENTS_PER_GROUP + at);
        else rest.push([at, event]);
      });
      pending.set(message.index, {
        name: message.name,
        events: rest,
        loaded: message.loaded,
        asked: message.asked,
      });
      applyInOrder();
      // A group's measured peak decides whether another worker fits, or
      // whether one must stop.
      shrink();
      grow();
      assign(worker);
    } catch (error) {
      fail(error instanceof Error ? error : Error(String(error)));
    }
  };
  /**
   * A group whose worker ended alone on it, with the full heap, fails alone:
   * its files are recorded as failed for now (the next run tries them
   * again), in group order; every other group keeps its results.
   */
  const failGroup = (index: number, message: string) => {
    const group = groups[index]!;
    arrived.add(index);
    pending.set(index, {
      name: groupName(group),
      events: group.roots.map((root, at) => [
        at,
        { deliver: [root.slice(1), operationalFailure(message)] },
      ]),
      loaded: undefined,
      asked: undefined,
    });
    applyInOrder();
  };
  /**
   * A worker has ended. One that ended on a group, however it ended (its
   * heap, a signal, a crash) and whatever its heap, has that group retried
   * alone with the full heap; a group that ends its worker alone too fails
   * alone (`failGroup`). One that ended before its model was built leaves
   * the work to the others (`lost`); alone with the full heap, it fails the
   * analysis.
   */
  const ended = (
    worker: Running,
    code: number | null,
    signalName: NodeJS.Signals | null,
  ) => {
    running.delete(worker);
    unmeasured.delete(worker);
    if (stopping === worker) stopping = undefined;
    if (!worker.ready) {
      starting--;
      const at = unfed.indexOf(worker);
      if (at >= 0) unfed.splice(at, 1);
    }
    if (feeding === worker) feed();
    if (failed || signal?.aborted) {
      if (running.size === 0) proceed();
      return;
    }
    const how = code !== null ? `code ${code}` : `signal ${signalName}`;
    if (worker.group !== undefined) {
      if (worker.only === undefined) retry.push(worker.group);
      else
        try {
          failGroup(
            worker.group,
            `The TypeScript analysis of ${groupName(groups[worker.group]!)} ended its worker (${how}), alone with the full heap`,
          );
        } catch (error) {
          return fail(error instanceof Error ? error : Error(String(error)));
        }
    } else if (!worker.ready && code !== 0) {
      if (!running.size && worker.limit >= ANALYSIS_HEAP_MB)
        return fail(
          Error(
            `A TypeScript analysis worker ended (${how}) building its model`,
          ),
        );
      lost = true;
    }
    if (running.size === 0) proceed();
    else grow();
  };
  /**
   * With no worker running: groups not yet handed out (every worker that
   * took groups ended) go to a new worker; then each group retried, alone,
   * one at a time, unless its results arrived after all; then the analysis
   * is done. A cancelled analysis ends here.
   */
  const proceed = () => {
    if (failed) return;
    if (signal?.aborted) return settle.resolve();
    if (queue.left) return spawn({ id: 0 });
    while (retry.length && arrived.has(retry[0]!)) retry.shift();
    if (retry.length) return spawn({ only: retry.shift()! });
    settle.resolve();
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    try {
      spawn();
      grow();
    } catch (error) {
      // One that could not start ends those started before it.
      fail(error instanceof Error ? error : Error(String(error)));
    }
    await finished;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  signal?.throwIfAborted();
  if (next !== groups.length)
    throw Error("A parallel TypeScript analysis did not finish every group");
  return analysis.close();
}
