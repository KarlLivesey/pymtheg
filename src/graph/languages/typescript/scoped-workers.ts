// SPDX-License-Identifier: MIT
// The programs that load an edited file, compared in several processes: as
// many as a full analysis would run, under the same bound on memory. Each
// builds the model of the same snapshot (analysis-worker.ts) and compares one
// program after another, the largest first. This process compares too, the
// smallest first, and does whatever a worker that ended leaves.
import { startChildWorker, type ChildWorker } from "../../child-worker.js";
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
import { takeAdded } from "./worker-added.js";

const MIB = 1024 * 1024;
/** A worker builds a model and reads the libraries before it compares: not
 * for fewer programs than this. */
const LEAST_PROGRAMS = 4;
/** How many programs a worker has before it, so that it does not wait for
 * this process, which is busy with a program of its own. */
const AHEAD = 3;

export interface Comparing {
  readonly model: ProjectModel;
  readonly files: readonly GraphFile[];
  readonly contexts: readonly ContextFile[];
  readonly dependencies: DependencyInputs | undefined;
  readonly edit: ComparedEdit;
  /** Those to compare, the largest first. */
  readonly groups: readonly ProjectGroup[];
  /** How many processes a full analysis would run. */
  readonly workers: number;
  readonly reserved: number;
  readonly signal: AbortSignal | undefined;
  /** Why an edit is not scoped after this comparison, if it is not. */
  readonly judge: (found: Comparison) => string | undefined;
}
interface Worker {
  readonly child: ChildWorker;
  /** The groups it was handed and has not answered for. */
  readonly groups: Set<number>;
}

/** How many processes of a full analysis's `workers` compare so many
 * programs in the memory there is, and the heap of each in MiB. */
function processes({ workers, reserved, groups }: Comparing) {
  const least = Math.ceil((2 * process.memoryUsage().heapUsed) / MIB);
  const budget = memoryBudget(reserved) / MIB;
  const many = Math.min(
    workers,
    Math.floor(groups.length / LEAST_PROGRAMS),
    Math.floor(budget / (least + OUTSIDE_HEAP_MB)),
  );
  const heap = Math.floor(budget / Math.max(1, many)) - OUTSIDE_HEAP_MB;
  return { many, heap: Math.min(ANALYSIS_HEAP_MB, Math.max(least, heap)) };
}

/**
 * Starts comparing in other processes. `handed` resolves once they have what
 * they need to go on while this one is busy; `finish` compares the rest with
 * `compare` beside them, and says why the edit is not scoped, if it is not:
 * the first reason found ends them all. `stop` ends them in any case.
 */
export function compareInWorkers(comparing: Comparing): {
  readonly handed: Promise<void>;
  finish(
    compare: (group: ProjectGroup) => Comparison,
  ): Promise<string | undefined>;
  stop(): void;
} {
  const { model, edit, dependencies, signal, judge } = comparing;
  const indexes = new Map(model.groups.map((group, index) => [group, index]));
  const queue = comparing.groups.map((group) => indexes.get(group)!);
  const running = new Set<Worker>();
  let reason: string | undefined;
  let failure: Error | undefined;
  /** Called when something changed that `finish` or `handed` waits for. */
  let wake: () => void = () => {};
  const changed = () => new Promise<void>((resolve) => (wake = resolve));
  const stop = () => {
    for (const { child } of running) child.kill();
    running.clear();
    wake();
  };
  const assign = (worker: Worker) => {
    while (worker.groups.size < AHEAD && queue.length) {
      const index = queue.shift()!;
      worker.groups.add(index);
      worker.child.send({
        kind: "compare",
        index,
      } satisfies CoordinatorMessage);
    }
  };
  const received = (worker: Worker, message: WorkerMessage) => {
    if (message.kind !== "compared" || !running.has(worker)) return;
    worker.groups.delete(message.index);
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
    count("analyze.typescript.comparisonWorkers");
    const worker: Worker = {
      groups: new Set(),
      child: startChildWorker(
        new URL("./analysis-worker.js", import.meta.url),
        [dependencies?.paths.root ?? ""],
        heap,
        {
          message: (message) => received(worker, message as WorkerMessage),
          exit: () => {
            // What it was on goes back, the first to be done again.
            if (running.delete(worker)) queue.unshift(...worker.groups);
            wake();
          },
        },
      ),
    };
    running.add(worker);
    return worker;
  };
  const crash = testHooks().crash?.group;
  /** Hands each worker its input, one after the other: each message is a
   * copy of the whole snapshot. */
  const hand = async () => {
    const { many, heap } = processes(comparing);
    const workers: Worker[] = [];
    for (let at = 0; at < many; at++) workers.push(start(heap));
    const input = {
      files: comparing.files.map((file) => ({ ...file, result: undefined! })),
      contexts: [...comparing.contexts],
      root: dependencies?.paths.root,
      shared: model.share,
      ...(crash === undefined ? {} : { crashGroup: crash }),
    };
    for (const worker of workers) {
      let sent = false;
      worker.child.send(
        { kind: "input", input } satisfies CoordinatorMessage,
        () => {
          sent = true;
          wake();
        },
      );
      while (!sent && running.has(worker)) await changed();
      if (!running.has(worker)) continue;
      worker.child.send({
        kind: "edit",
        edit,
        syntaxFailures: [...model.syntaxFailures],
        parseFailures: [...model.parseFailures],
      } satisfies CoordinatorMessage);
      assign(worker);
    }
  };
  signal?.addEventListener("abort", stop, { once: true });
  const handed = hand();
  return {
    handed,
    stop() {
      signal?.removeEventListener("abort", stop);
      stop();
    },
    async finish(compare) {
      for (;;) {
        // What the workers said meanwhile comes first.
        await new Promise((resolve) => setImmediate(resolve));
        signal?.throwIfAborted();
        if (failure) throw failure;
        if (reason !== undefined) return reason;
        const index = queue.pop();
        if (index !== undefined) {
          reason = judge(compare(model.groups[index]!));
          continue;
        }
        if (![...running].some(({ groups }) => groups.size)) return undefined;
        await changed();
      }
    },
  };
}
