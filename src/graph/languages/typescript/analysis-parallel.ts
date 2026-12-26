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
import type { ChildWorker } from "../../child-worker.js";
import { usableMemory } from "../../usable-memory.js";
import { count } from "../../work.js";
import { GRAPH_HEAP_MB as ANALYSIS_HEAP_MB } from "../../worker-heap.js";
import type { AnalyzedFile, ContextFile, ModuleNotice } from "../../types.js";
import type { DependencyInputs } from "../../dependency-inputs.js";
import { groupName } from "./analysis-common.js";
import { inGroupOrder } from "./analysis-order.js";
import { operationalFailure } from "./analysis-results.js";
import {
  openAnalysis,
  type ResultSink,
  type RunInputs,
} from "./analysis-run.js";
// Types only: the worker module runs only in a worker process.
import type {
  CoordinatorMessage,
  WorkerInput,
  WorkerMessage,
} from "./analysis-worker.js";
import type { ProjectModel } from "./project.js";
import { projectRuns, SHARED_SOURCE } from "./shared-projects.js";
import {
  readyAgainWithin,
  startWorker,
  takeWorker,
  type StartedWorker,
} from "./started-worker.js";
import { takeAdded, type Added } from "./worker-added.js";

const MIB = 1024 * 1024;
/**
 * The most worker processes a full analysis may start: never more than the
 * CPUs or the groups; 0 runs it in this thread. How many run is decided as
 * they go (`runAnalysisInWorkers`): as many as half of the memory free at the
 * start holds, so a laptop runs few and a server many, and neither swaps.
 */
export function analysisWorkers(
  model: ProjectModel,
  files: number,
  reserved = 0,
  notice?: (notice: ModuleNotice) => void,
): number {
  const { groups } = model;
  const test = testHooks();
  if (Object.keys(test).length) return groups.length > 1 ? 2 : 0;
  if (!worthWorkers(model, files)) return 0;
  if (memoryBudget(reserved) < 2 * MIN_WORKER_BYTES) {
    const free = 2 * memoryBudget(reserved);
    notice?.(littleMemory(free));
    // No room for two workers of the smallest size seen: one, whose heap ends
    // where the memory does, as this process's would grow until it is killed.
    // With less, what a second process takes for itself is too much.
    return free < ONE_APART_BYTES ? 0 : 1;
  }
  // Half of the CPUs, as half of the free memory: the machine keeps the rest.
  const byCpu = Math.max(1, Math.floor(cpus().length / 2));
  const byFiles = Math.max(2, Math.round(files / FILES_PER_WORKER));
  // None ends before the worker with the largest project does. One more than
  // its size asks for: the smaller projects take longer for theirs.
  const besideLargest = Math.ceil(inLargest(model)) + 1;
  const most = Math.min(
    MOST_WORKERS,
    byCpu,
    groups.length,
    byFiles,
    besideLargest,
  );
  return most > 1 ? most : 0;
}
/** Each worker builds the model again: worth it only for a larger project. */
const worthWorkers = ({ groups }: ProjectModel, files: number) =>
  groups.length >= MIN_GROUPS && files >= MIN_FILES;
/** How many times as large as the largest project all of them are. */
function inLargest(model: ProjectModel): number {
  let [total, largest] = [0, 0];
  for (const group of model.groups) {
    const size = model.sourceSize(group) + PROJECT_ITSELF;
    total += size;
    largest = Math.max(largest, size);
  }
  return total / largest;
}
/** How many times as fast as in one process a full analysis is counted to be,
 * on any machine: with up to six processes, trpc's was 4 to 5 times. */
export const fasterInWorkers = (model: ProjectModel, files: number): number =>
  worthWorkers(model, files) ? Math.min(3, inLargest(model)) : 1;
/** What to say where memory does not hold two workers. */
const littleMemory = (free: number): ModuleNotice => ({
  code: "little-memory",
  message: `Only ${(free / 1024 / MIB).toFixed(1)} GB of memory is free. The TypeScript analysis runs in one process, slowly, and the system may end this command. A large project needs 2 GB or more: close other programs, or raise the memory limit.`,
  files: [],
});
/** Each worker makes its own model, libraries and optimized code. */
const FILES_PER_WORKER = 250;
/** What a project costs beside its own source, as so much more of it. */
const PROJECT_ITSELF = 8 * 1024;
/** From here on a further worker adds more to the work than it takes off the
 * time, in proportion: what is left is this process's own part. */
const MOST_WORKERS = 6;
/** Half of the memory usable now, `reserved` for other analyses left out. */
export const memoryBudget = (reserved: number) =>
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
export function testHooks(): Pick<WorkerInput, "outOfMemoryGroup" | "hang"> & {
  crash?: { group: string; alone: boolean };
  killStarting?: true;
  /** Of a comparison (scoped-workers.ts): the group on which its worker is
   * killed, or never answers and is soon given up; or every worker is killed
   * before it is given one ("starting"), or stopped, and takes nothing. */
  comparison?: { group: string; ends: boolean };
} {
  if (process.env.PYMTHEG_TEST !== "1") return {};
  const group = process.env.PYMTHEG_TEST_TS_HANG_GROUP,
    socket = process.env.PYMTHEG_TEST_TS_HANG_SOCKET;
  const outOfMemoryGroup = process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP;
  const crash = process.env.PYMTHEG_TEST_TS_CRASH_GROUP;
  const comparison = process.env.PYMTHEG_TEST_TS_COMPARISON;
  return {
    ...(comparison
      ? {
          comparison: {
            group: comparison,
            ends: process.env.PYMTHEG_TEST_TS_COMPARISON_HANGS !== "1",
          },
        }
      : {}),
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
/** The least free memory with which the analysis runs apart from this process. */
const ONE_APART_BYTES = 2 * MIN_WORKER_BYTES;
const MIN_GROUPS = 4;
const MIN_FILES = 500;
/** Room above the largest measured heap for each worker. */
const HEADROOM = 1.25;
/**
 * What a worker may hold beside its capped heap: code, stacks, young objects
 * and native memory. Node processes that filled a heap of 512 to 4096 MiB
 * held at most 100 MiB more.
 */
export const OUTSIDE_HEAP_MB = 256;
/** The heap a worker starts with, or more where there is more: enough for most
 * checkouts (prettier and trpc lose none with it, but with 0.9 GB). */
const FIRST_HEAP_MB = 1280;
/** The heap after one was lost with that: on webpack a worker had up to 1.3 GB
 * in use, and took no longer with this than with 8 GB. */
const LARGER_HEAP_MB = 2560;
/** A worker process as the coordinator follows it. */
interface Running {
  child: ChildWorker;
  /** Its place among the workers started. */
  readonly id: number;
  /** Whether it was started after every other had ended, with the memory
   * that is free. It does what is left and the groups to retry. */
  readonly alone: boolean;
  /** Whether it has answered for a group. */
  answered: boolean;
  /** Its heap, in MiB. */
  readonly limit: number;
  /** The groups it was handed whose results have not arrived. */
  groups: readonly number[];
  /** Whether it compared an edit before, and what it is asked is to begin
   * again. */
  readonly handedOn: boolean;
  /** Whether it has built its model. */
  ready: boolean;
  /** Whether it takes no further group: larger ones follow it. */
  outgrown: boolean;
  /** Its memory, as it last said. */
  rss: number;
}
const sourceOf = (model: ProjectModel, run: readonly number[]) =>
  run.reduce((sum, at) => sum + model.sourceSize(model.groups[at]!), 0);
/** Half of the source each worker analyses if all do the same. Runs of
 * several projects hold no more, so that the last ones to run do not leave
 * the other workers idle. */
const halfShare = (model: ProjectModel, workers: number) =>
  sourceOf(model, [...model.groups.keys()]) / (workers * 2);

/**
 * The runs of groups not yet handed out. Runs next to each other load much
 * the same files, and a program starts from the parses of the one before it:
 * a worker takes the run after its last one. Where another worker has been
 * already, it goes on in the middle of the longest stretch left.
 *
 * So that none starts last and runs on alone, the largest run goes first
 * where it is one project of more than `large` source, and once no stretch
 * left holds as much.
 */
function runQueue(
  model: ProjectModel,
  runs: readonly (readonly number[])[],
  large: number,
): {
  left: number;
  take: (worker: number, bySize: boolean) => readonly number[];
} {
  const sizes = runs.map((run) => sourceOf(model, run));
  const bySizes = [...runs.keys()].sort((a, b) => sizes[b]! - sizes[a]!);
  const taken = runs.map(() => false);
  const last = new Map<number, number>();
  /** The longest stretch left: where it starts, and its source. */
  const longest = () => {
    let best = { from: taken.indexOf(false), size: 0 };
    for (let at = 0, from = 0, size = 0; at < runs.length; at++) {
      if (taken[at]) [from, size] = [at + 1, 0];
      else if ((size += sizes[at]!) > best.size) best = { from, size };
    }
    return best;
  };
  const choose = (worker: number, bySize: boolean) => {
    const largest = bySizes.find((at) => !taken[at])!;
    if (bySize && sizes[largest]! > large) return largest;
    const next = (last.get(worker) ?? -1) + 1;
    if (next < runs.length && !taken[next]) return next;
    const { from, size } = longest();
    if (bySize && size <= large) return largest;
    let at = from;
    for (let half = size / 2; (half -= sizes[at]!) > 0; ) at++;
    return at;
  };
  const queue = {
    left: runs.length,
    /** `bySize`: whether the largest may go first. */
    take(worker: number, bySize: boolean) {
      const at = choose(worker, bySize);
      taken[at] = true;
      last.set(worker, at);
      queue.left--;
      return runs[at]!;
    },
  };
  return queue;
}

export async function runAnalysisInWorkers(
  inputs: RunInputs,
  contexts: readonly ContextFile[],
  dependencies: DependencyInputs | undefined,
  model: ProjectModel,
  sink: ResultSink | undefined,
  workers: number,
  signal: AbortSignal | undefined,
  reserved = 0,
  /** Workers that compared the edit before: they go on from what they have
   * parsed. */
  started: StartedWorker[] = [],
): Promise<AnalyzedFile[]> {
  const analysis = openAnalysis(inputs, model, undefined, sink);
  const arrive = inGroupOrder(analysis.run, !!sink);
  const groups = model.groups;
  const workerInput: WorkerInput = {
    // A stored result is not an input of a full analysis.
    files: inputs.files.map((file) => ({ ...file, result: undefined! })),
    contexts: [...contexts],
    root: dependencies?.paths.root,
    shared: model.share,
  };
  const test = testHooks();
  /** How many workers were started. */
  let places = 0;
  /** Workers not yet exited. */
  const running = new Set<Running>();
  const stop = () => {
    for (const worker of running) worker.child.kill();
  };
  const least = Math.ceil((2 * process.memoryUsage().heapUsed) / MIB);
  const most = (limit: number) => (limit + OUTSIDE_HEAP_MB) * MIB;
  /** Half of the memory free at the start: the rest is for everything else. */
  const budget = test.killStarting ? 2 * most(least) : memoryBudget(reserved);
  /**
   * What the heaps of all workers together may take: what is free now, but
   * for as much as this process holds already, which grows with the results.
   */
  const ceiling = () =>
    Object.keys(test).length
      ? Infinity
      : usableMemory() - reserved - process.memoryUsage.rss();
  /**
   * The heap a worker may grow to, at least twice the model's (this thread
   * built the same model: its heap in use is that and more): an equal part
   * of what is free, or the first heap, for fewer workers (`fits`). So
   * together they never hold more than is free. What they do
   * hold is measured after each group, and past the budget the newest stops
   * (`shrink`), where one that reaches its cap is lost with its groups. Those
   * are retried by one that runs alone once the others have finished
   * (`proceed`), and the others make room for larger ones (`stepUp`).
   */
  const small = test.outOfMemoryGroup !== undefined || test.killStarting;
  const atMost = ceiling();
  const heapOf = (parts: number) =>
    Math.min(
      ANALYSIS_HEAP_MB,
      Math.floor(atMost / parts / MIB) - OUTSIDE_HEAP_MB,
    );
  let cap = small
    ? least
    : Math.max(
        least,
        heapOf(workers),
        Math.min(FIRST_HEAP_MB, heapOf(Math.min(2, workers))),
      );
  /** What one is counted with until it has been measured: its share of the
   * budget. */
  const share = Math.min(
    cap,
    Math.max(least, Math.floor(budget / workers / MIB)),
  );
  /** The groups to hand out. */
  const large = halfShare(model, workers);
  const queue = runQueue(
    model,
    projectRuns(model, Math.min(SHARED_SOURCE, large)),
    large,
  );
  /** Groups whose worker ended on them, to retry alone. */
  const retry: number[] = [];
  /** Groups whose results have arrived. */
  const arrived = new Set<number>();
  /** The most a worker was seen to need: the largest heap one has reported
   * after a group, the heap one ended at, and what each held when together
   * they held too much. */
  let peak = 0;
  /** The largest heap of a built model, before any program. */
  let model0 = 0;
  /** What the running workers hold, as each last said. */
  const inUse = () => {
    let total = 0;
    for (const worker of running) total += worker.rss;
    return total;
  };
  /** What a worker holds now, on average: its heap, code and native memory
   * too, which a worker's own heap figure leaves out. */
  const perWorker = () => {
    let said = 0;
    for (const worker of running) if (worker.rss) said++;
    return said ? inUse() / said : 0;
  };
  /**
   * What a worker needs: the largest measured heap with headroom (until a
   * group is measured, twice the model's heap; 0 before any model).
   */
  const need = () =>
    // Until a group is measured, at least twice the model's heap: a
    // worker's programs come on top of its model.
    Math.max(peak, perWorker(), peak ? 0 : model0 * 2) * HEADROOM;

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
  /** Takes over what a worker found out, sent with each group and when it
   * finishes. */
  const merge = (added: Added) => takeAdded(model, dependencies, added);
  /** Workers that have not yet built their model. */
  let starting = 0;
  /** Whether one ended before it had its model, most likely for its memory:
   * no worker is added beside the others after that. */
  let unstarted = false;
  /**
   * Workers that have not yet finished a group. A model is a fraction of
   * what a worker holds once its programs are built (microsoft/TypeScript:
   * a 0.3 GiB model, a 4.9 GiB group), so until then each counts as its
   * whole share.
   */
  const unmeasured = new Set<Running>();
  /** The worker asked to stop and not yet exited, if any. */
  let stopping: Running | undefined;
  /**
   * Past the budget (a later group needing more than the earlier ones
   * measured), the most recently started worker still running takes no
   * further group, one at a time, each once the one before has exited and
   * freed its memory; the first worker always runs on. What each held
   * then is what one needs: as many are not started again.
   */
  const shrink = () => {
    if (stopping || running.size < 2 || inUse() <= budget) return;
    stopping = [...running].at(-1);
    peak = Math.max(peak, perWorker());
  };
  /**
   * Whether the budget holds one more worker: a whole share for it and for
   * each unmeasured one, beside the need of the others.
   * With every worker measured, the measured need alone decides, for one
   * worker more (adding many at once on a model's cost ran 15 workers in
   * 11 GiB against a 6 GiB budget).
   */
  const fits = () => {
    const each = need();
    if (running.size >= workers || (running.size + 1) * each > budget)
      return false;
    // One that runs alone may take all that is free.
    if ([...running].some(({ alone }) => alone)) return false;
    let promised = most(cap);
    for (const { limit } of running) promised += most(limit);
    if (promised > atMost) return false;
    if (each && !unmeasured.size) return true;
    const measured = running.size - unmeasured.size;
    return (unmeasured.size + 1) * most(share) + measured * each <= budget;
  };
  /**
   * Adds workers while they fit the budget and there are more groups than
   * workers about to take one. Called at the start, when a worker has built
   * its model or ended, and after each group. One that ended on its groups
   * is followed by another, if that fits beside the heap it ended at: its
   * groups are not handed out again but to one that runs alone, so each
   * end leaves fewer.
   */
  const grow = () => {
    while (
      !failed &&
      !unstarted &&
      !stopping &&
      // A group message queued before a cancellation starts no worker.
      !signal?.aborted &&
      starting < queue.left &&
      fits()
    )
      spawn();
  };
  /** What one that runs alone takes next: what was not handed out, then the
   * groups to retry. */
  const next = (worker: Running): readonly number[] => {
    if (queue.left) return queue.take(worker.id, !unmeasured.has(worker));
    while (retry.length && arrived.has(retry[0]!)) retry.shift();
    return retry.splice(0, 1);
  };
  /** Hands a worker its next group, or tells it to stop: the one that is to
   * stop, or with none left. */
  const assign = (worker: Running) => {
    if (worker.groups.length || heldForTest(worker)) return;
    if (failed || signal?.aborted) worker.groups = [];
    else if (worker.alone) worker.groups = next(worker);
    else if (queue.left && worker !== stopping && !worker.outgrown)
      // Large projects may run at once only while the running workers'
      // shares together fit the budget, and none is a worker's first, whose
      // cost is to be seen soon (`fits`).
      worker.groups = queue.take(
        worker.id,
        !unmeasured.has(worker) && running.size * share * MIB <= budget,
      );
    if (!worker.groups.length) return worker.child.send({ kind: "stop" });
    worker.child.send({ kind: "groups", indexes: worker.groups });
  };
  /** The heap of a worker that runs alone: what is free now (`ceiling`). */
  const heapFree = () =>
    Math.min(
      ANALYSIS_HEAP_MB,
      Math.max(least, Math.floor(ceiling() / MIB) - OUTSIDE_HEAP_MB),
    );
  /**
   * After one was lost on its work: the equal part was too little, so the
   * others end after what they are on, and those that follow get the heap
   * most programs need, as many as fit. Once: what does not fit in that is
   * left to one that runs alone.
   */
  const stepUp = () => {
    const larger = Math.min(LARGER_HEAP_MB, heapOf(1));
    if (larger <= cap) return;
    count("analyze.typescript.workersLarger");
    cap = larger;
    for (const worker of running) {
      worker.outgrown = true;
      if (worker.ready) assign(worker);
    }
  };
  /** Tests only: with a group that runs out of memory, the others wait until
   * it has, so that there is work left for those that follow. */
  let awaited =
    test.outOfMemoryGroup !== undefined &&
    groups.some((group) => groupName(group) === test.outOfMemoryGroup);
  const heldForTest = (worker: Running) => awaited && worker.id > 0;
  /**
   * Starts a worker: one of several, under the cap, or one that runs
   * `alone`. That one takes the first place, and what follows its work.
   */
  const spawn = (alone = false) => {
    const limit = alone ? heapFree() : cap;
    const own =
      (!alone && takeWorker(started)) || startWorker(workerInput.root, limit);
    count("analyze.typescript.workers");
    count("analyze.typescript.worker-heap-mb", own.heap);
    const worker: Running = {
      id: alone ? 0 : places,
      alone,
      answered: false,
      limit: own.heap,
      groups: [],
      handedOn: own.fed,
      ready: false,
      outgrown: false,
      rss: own.rss,
      child: own.child,
    };
    own.listener = {
      message: (message) => receive(worker, message),
      exit: (code, signal) => ended(worker, code, signal),
    };
    places++;
    running.add(worker);
    unmeasured.add(worker);
    starting++;
    if (own.fed) {
      count("analyze.typescript.workersHandedOn");
      own.child.send({ kind: "again" } satisfies CoordinatorMessage);
      const patience = readyAgainWithin(own);
      setTimeout(
        () => {
          if (!worker.ready) own.child.kill();
        },
        test.comparison?.ends === false ? 1000 : patience,
      ).unref();
    } else {
      unfed.push(worker);
      if (!feeding) feed();
    }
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
    const { alone } = worker;
    const fed = () => {
      if (feeding === worker) feed();
    };
    worker.child.send(
      {
        kind: "input",
        input: {
          ...workerInput,
          ...(test.outOfMemoryGroup !== undefined && !alone
            ? { outOfMemoryGroup: test.outOfMemoryGroup }
            : {}),
          ...(test.hang ? { hang: test.hang } : {}),
          ...(test.crash && (!alone || test.crash.alone)
            ? { crashGroup: test.crash.group }
            : {}),
        },
      } satisfies CoordinatorMessage,
      fed,
    );
  };
  const receive = (worker: Running, message: WorkerMessage) => {
    try {
      if (message.kind === "compared") return;
      if (message.kind === "done") return merge(message.added);
      worker.rss = message.rss;
      if (message.kind === "ready") {
        // The first one of a worker that was handed on, read only now.
        if (worker.handedOn && !message.again) return;
        model0 = Math.max(model0, message.heap);
        worker.ready = true;
        starting--;
        assign(worker);
        grow();
        return;
      }
      if (!worker.groups.includes(message.index))
        throw Error(
          `A TypeScript analysis worker answered for group ${message.index}, not one it was given`,
        );
      worker.groups = worker.groups.filter((at) => at !== message.index);
      worker.answered = true;
      // A group retried after its result was sent after all is applied
      // once (a worker's results are all read before it counts as ended).
      if (arrived.has(message.index)) return assign(worker);
      peak = Math.max(peak, message.heap);
      unmeasured.delete(worker);
      arrived.add(message.index);
      merge(message.added);
      if (message.name !== groupName(groups[message.index]!))
        throw Error(
          `A TypeScript analysis worker built a different project group ${message.index}`,
        );
      arrive(message.index, message);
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
   * A group whose worker ended alone on it, with all that is free, fails alone:
   * its files are recorded as failed for now (the next run tries them
   * again), in group order; every other group keeps its results.
   */
  const failGroup = (index: number, message: string) => {
    const group = groups[index]!;
    arrived.add(index);
    arrive(index, {
      events: group.roots.map((root) => ({
        deliver: [root.slice(1), operationalFailure(message)],
      })),
      loaded: undefined,
      asked: undefined,
      names: undefined,
    });
  };
  /**
   * A worker has ended. One that ended on a group, however it ended (its
   * heap, a signal, a crash) and whatever its heap, has that group retried
   * by one that runs alone. A group that ends that one too, with nothing
   * before or beside it, does not fit, and fails alone (`failGroup`). One
   * that ended before its model was built leaves the work to the others, or
   * to one that runs alone; that one fails the analysis.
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
    const unbuilt = !worker.ready && code !== 0;
    try {
      if (unbuilt && worker.alone)
        throw Error(
          `A TypeScript analysis worker ended (${how}) building its model`,
        );
      if (unbuilt) unstarted = true;
      else if (worker.alone && !worker.answered && worker.groups.length === 1) {
        const [index] = worker.groups;
        failGroup(
          index!,
          `The TypeScript analysis of ${groupName(groups[index!]!)} ended its worker (${how}), alone with the memory that is free (${worker.limit} MiB)`,
        );
      } else if (worker.groups.length) {
        // With others, or after them, what those hold may have ended it.
        retry.push(...worker.groups);
        peak = Math.max(peak, worker.limit * MIB);
        awaited = false;
        if (!worker.alone) stepUp();
      }
    } catch (error) {
      return fail(error instanceof Error ? error : Error(String(error)));
    }
    if (!worker.alone) grow();
    if (running.size === 0) proceed();
  };
  /**
   * With no worker running: what was not handed out (every worker that took
   * groups ended) and what is to be retried, unless its results arrived
   * after all, go to one that runs alone; then the analysis is done.
   * A cancelled analysis ends here.
   */
  const proceed = () => {
    if (failed) return;
    if (signal?.aborted) return settle.resolve();
    const waits = (index: number) => !arrived.has(index);
    if (queue.left || retry.some(waits)) return spawn(true);
    settle.resolve();
  };
  // Its event is over: the workers would wait for an input that never comes.
  signal?.throwIfAborted();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    try {
      spawn(workers === 1);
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
  if (arrived.size !== groups.length)
    throw Error("A parallel TypeScript analysis did not finish every group");
  return analysis.close();
}
