// SPDX-License-Identifier: MIT
// The programs that load an edited file, compared in several processes: as
// many as a full analysis would run, under the same bound on memory. Each
// builds the model of the same snapshot (analysis-worker.ts) and compares one
// program after another, the largest first. This process compares too, the
// smallest first, and does whatever a worker that ended leaves.
import type { DependencyInputs } from "../../dependency-inputs.js";
import type { ContextFile, GraphFile } from "../../types.js";
import { count } from "../../work.js";
import { GRAPH_HEAP_MB as ANALYSIS_HEAP_MB } from "../../worker-heap.js";
import {
  memoryBudget,
  OUTSIDE_HEAP_MB,
  testHooks,
} from "./analysis-parallel.js";
// Types only: the worker module runs only in a worker process.
import type { CoordinatorMessage, WorkerMessage } from "./analysis-worker.js";
import type { ProjectGroup, ProjectModel } from "./project.js";
import type { ComparedEdit, Comparison } from "./scoped-compare.js";
import {
  startWorker,
  takeWorker,
  type StartedWorker,
} from "./started-worker.js";
import { takeAdded } from "./worker-added.js";

const MIB = 1024 * 1024;
/** How many programs there are for each worker, at least: it builds a model and
 * reads the libraries first. With half of it the edits measured took as long,
 * for a fifth more work. */
const LEAST_PROGRAMS = 8;
/** And what they cost, at least, in thousand million instructions: a start is
 * some three on a small project, and with the sources to parse 10 to 25. */
const LEAST_COST = 8;
/** The same where this process kept what it parsed for the last edit: a worker
 * parses all of that first. On mermaid (54 by the count) one made it 8 s of
 * work and 4.6 s of time, and none 2.5 s of both. */
const LEAST_COST_BESIDE_KEPT = 100;
/** How many programs a worker has before it, so that it does not wait for
 * this process, which is busy with a program of its own. */
const AHEAD = 3;

/** A worker that has said nothing for this long, and for so many times as long
 * as any took that did, is ended, and the edit with it: a call inside the
 * compiler cannot be left otherwise. What is found is then the same, from the
 * whole project. */
const PATIENCE = { milliseconds: 60_000, times: 10 };

/** Why an edit is not scoped where one was ended for that. */
const NO_ANSWER = "a comparison without an end";

export interface Comparing {
  readonly model: ProjectModel;
  readonly files: readonly GraphFile[];
  readonly contexts: readonly ContextFile[];
  readonly dependencies: DependencyInputs | undefined;
  readonly edit: ComparedEdit;
  /** Those to compare, each run together (`compareTogether`), the largest
   * first. */
  readonly runs: readonly (readonly ProjectGroup[])[];
  /** What comparing them costs, worked out beforehand (scoped-cost.ts). */
  readonly cost: number;
  /** How many processes a full analysis would run. */
  readonly workers: number;
  readonly reserved: number;
  readonly signal: AbortSignal | undefined;
  /** Workers of an attempt before this one; those of this one go there. */
  readonly started: StartedWorker[];
  /** Why an edit is not scoped after this comparison, if it is not. */
  readonly judge: (found: Comparison) => string | undefined;
}
interface Worker {
  readonly started: StartedWorker;
  /** The runs it was handed and has not answered for. */
  readonly groups: Set<number>;
  /** How many messages to it are not yet written. */
  unsent: number;
}

/** How many processes of a full analysis's `workers` compare so many
 * programs in the memory there is, and the heap of each in MiB. */
function processes({ model, workers, reserved, runs, cost }: Comparing) {
  const least = Math.ceil((2 * process.memoryUsage().heapUsed) / MIB);
  const budget = memoryBudget(reserved) / MIB;
  const many = Math.min(
    workers,
    Math.floor(runs.length / LEAST_PROGRAMS),
    // Tests have small projects.
    testHooks().comparison
      ? workers
      : Math.floor(
          cost / (model.beganWithKept ? LEAST_COST_BESIDE_KEPT : LEAST_COST),
        ),
    Math.floor(budget / (least + OUTSIDE_HEAP_MB)),
  );
  // As in the full analysis, which may follow in them: twice their share.
  const share = Math.max(least, Math.floor(budget / Math.max(1, workers)));
  return { many, heap: Math.min(ANALYSIS_HEAP_MB, 2 * share) };
}

/** Each time workers are asked to compare: a late answer to an earlier one
 * does not count. */
let rounds = 0;

/**
 * Starts comparing in other processes. `handed` resolves once they have what
 * they need to go on while this one is busy; `finish` compares the rest with
 * `compare` beside them, and says why the edit is not scoped, if it is not:
 * the first reason found stops them all. `release` lets go of them: into
 * `started`, for whoever analyses next, or ended.
 */
export function compareInWorkers(comparing: Comparing): {
  readonly handed: Promise<void>;
  finish(
    compare: (run: readonly ProjectGroup[]) => Comparison,
  ): Promise<string | undefined>;
  release(): void;
} {
  const { model, edit, dependencies, signal, judge, started } = comparing;
  const round = ++rounds;
  const indexes = new Map(model.groups.map((group, index) => [group, index]));
  const queue = [...comparing.runs.keys()];
  /** Those without an answer yet, whoever has them. */
  const open = new Set(queue);
  const running = new Set<Worker>();
  let reason: string | undefined;
  let failure: Error | undefined;
  /** Called when something changed that `finish` or `handed` waits for. */
  let wake: () => void = () => {};
  const changed = () => new Promise<void>((resolve) => (wake = resolve));
  /** Nothing they still answer is heard. Unless one is lost in a comparison
   * (`end`) they go on from here in the next analysis. */
  const stop = (end = false) => {
    for (const worker of running) {
      worker.started.listener = undefined;
      if (end) worker.started.child.kill();
      else started.push(worker.started);
    }
    running.clear();
    wake();
  };
  const abort = () => stop(true);
  const send = (worker: Worker, message: CoordinatorMessage) => {
    worker.unsent++;
    worker.started.child.send(message, () => {
      worker.unsent--;
      wake();
    });
  };
  const assign = (worker: Worker) => {
    while (running.has(worker) && worker.groups.size < AHEAD && queue.length) {
      const index = queue.shift()!;
      worker.groups.add(index);
      send(worker, {
        kind: "compare",
        index,
        groups: comparing.runs[index]!.map((group) => indexes.get(group)!),
      });
    }
  };
  const received = (worker: Worker, message: WorkerMessage) => {
    if (message.kind !== "compared" || message.round !== round) return;
    worker.groups.delete(message.index);
    open.delete(message.index);
    const now = performance.now();
    slowest = Math.max(slowest, now - answered);
    answered = now;
    try {
      takeAdded(model, dependencies, message.added);
    } catch (error) {
      failure ??= error instanceof Error ? error : Error(String(error));
    }
    for (const [path, cause] of message.failed)
      if (!model.parseFailures.has(path)) model.parseFailures.set(path, cause);
    reason ??= judge(message.comparison);
    if (reason ?? failure) return stop();
    assign(worker);
    wake();
  };
  const start = (heap: number): Worker => {
    let own = takeWorker(started);
    if (!own) {
      count("analyze.typescript.comparisonWorkers");
      own = startWorker(dependencies?.paths.root, heap);
    }
    const worker: Worker = { started: own, groups: new Set(), unsent: 0 };
    own.listener = {
      message: (message) => received(worker, message),
      exit: () => {
        // What it was on goes back, the first to be done again.
        if (running.delete(worker)) queue.unshift(...worker.groups);
        wake();
      },
    };
    running.add(worker);
    return worker;
  };
  const { comparison } = testHooks();
  /** Hands each worker its input, one after the other: each message is a
   * copy of the whole snapshot. */
  const hand = async () => {
    const { many, heap } = processes(comparing);
    const workers: Worker[] = [];
    for (let at = 0; at < many; at++) workers.push(start(heap));
    if (comparison?.group === "starting") {
      for (const { started: own } of workers)
        own.child.kill(comparison.ends ? undefined : "SIGSTOP");
      while (comparison.ends && running.size) await changed();
    }
    const input = {
      files: comparing.files.map((file) => ({ ...file, result: undefined! })),
      contexts: [...comparing.contexts],
      root: dependencies?.paths.root,
      shared: model.share,
      ...(comparison && { comparison }),
    };
    for (const worker of workers) {
      if (!worker.started.fed) send(worker, { kind: "input", input });
      worker.started.fed = true;
      send(worker, {
        kind: "edit",
        round,
        edit,
        syntaxFailures: [...model.syntaxFailures],
        parseFailures: [...model.parseFailures],
      });
      assign(worker);
      // All of it written: this process has no time for that once it compares.
      // One that takes nothing is ended, and its programs go to the others.
      while (worker.unsent && running.has(worker))
        if (await silent(true)) worker.started.child.kill();
    }
  };
  let answered = performance.now();
  let slowest = 0;
  /** Waits until something changed; true when nothing did for too long.
   * `starting`: while a worker takes its input. (Tests are soon out of patience
   * with one that never goes on, not with one that is slow to start.) */
  const silent = async (starting = false): Promise<boolean> => {
    const { milliseconds, times } = PATIENCE;
    const never =
      comparison?.ends === false &&
      (!starting || comparison.group === "starting");
    const left = never ? 1000 : Math.max(milliseconds, times * slowest);
    let timer: NodeJS.Timeout;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), left);
    });
    const spoke = changed().then(() => false);
    return Promise.race([spoke, late]).finally(() => clearTimeout(timer));
  };
  signal?.throwIfAborted();
  signal?.addEventListener("abort", abort, { once: true });
  const handed = hand();
  return {
    handed,
    release() {
      signal?.removeEventListener("abort", abort);
      stop();
    },
    async finish(compare) {
      for (;;) {
        // What the workers said meanwhile comes first.
        await new Promise((resolve) => setImmediate(resolve));
        signal?.throwIfAborted();
        if (failure) throw failure;
        if (reason !== undefined) return reason;
        if (!open.size) return undefined;
        const busy = [...running].some(({ groups }) => groups.size);
        // With no worker left to answer, what is open is done here.
        const index = queue.pop() ?? (busy ? undefined : [...open][0]);
        if (index !== undefined) {
          reason = judge(compare(comparing.runs[index]!));
          open.delete(index);
        } else if (await silent()) {
          stop(true);
          return NO_ANSWER;
        }
      }
    },
  };
}
