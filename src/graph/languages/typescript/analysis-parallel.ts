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
import type {
  GroupEvent,
  WorkerInput,
  WorkerMessage,
} from "./analysis-worker.js";
import type { ProjectModel } from "./project.js";
import type { SyntaxFailure } from "./project-syntax.js";

const MIB = 1024 * 1024;
/**
 * Worker threads for a parallel analysis: as many heaps as free memory
 * holds, never more than the CPUs, at least one (then the analysis runs
 * in this thread, as before).
 */
export function analysisWorkers(groups: number, files: number): number {
  // Each worker builds the model again: worth it only for a larger project.
  if (groups < MIN_GROUPS || files < MIN_FILES) return 1;
  const byMemory = Math.floor(freemem() / MIB / ANALYSIS_HEAP_MB);
  return Math.max(1, Math.min(cpus().length, byMemory, groups));
}
const MIN_GROUPS = 4;
const MIN_FILES = 500;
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
  /** Events held for in-order application, by group index. */
  const held = new Map<number, Extract<WorkerMessage, { kind: "group" }>>();
  let next = 0;
  const applyInOrder = () => {
    for (let message = held.get(next); message; message = held.get(next)) {
      held.delete(next);
      const group = groups[next]!;
      if (groupName(group) !== message.name)
        throw Error(
          `A TypeScript analysis worker built a different project group ${next}`,
        );
      message.events.forEach((event, at) => {
        const order = next * EVENTS_PER_GROUP + at;
        if ("retract" in event) run.retract(...event.retract, order);
        else if (!emitsAtOnce(event)) run.deliver(...event.deliver, order);
      });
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
  const counter = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const workerInput: WorkerInput = {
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
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await Promise.all(
      Array.from({ length: workers }, () => {
        const thread = new Worker(
          new URL("./analysis-worker.js", import.meta.url),
          {
            workerData: workerInput,
            resourceLimits: { maxOldGenerationSizeMb: ANALYSIS_HEAP_MB },
          },
        );
        threads.push(thread);
        return new Promise<void>((resolve, reject) => {
          thread.on("message", (message: WorkerMessage) => {
            try {
              if (message.kind === "done") {
                for (const [path, failure] of message.syntaxFailures)
                  if (!model.syntaxFailures.has(path))
                    model.syntaxFailures.set(path, failure as SyntaxFailure);
                if (dependencies)
                  for (const [key, value] of message.used)
                    if (!dependencies.used.has(key))
                      dependencies.used.set(key, value as never);
                if (dependencies) {
                  // Every installed path a worker probed is an input of the run.
                  for (const [path, entry] of message.entries)
                    if (!dependencies.entries.has(path))
                      dependencies.entries.set(path, entry as never);
                  if (message.refreshed) dependencies.refreshed = true;
                }
                return;
              }
              message.events.forEach((event, at) => {
                if (emitsAtOnce(event) && "deliver" in event)
                  run.deliver(
                    ...event.deliver,
                    message.index * EVENTS_PER_GROUP + at,
                  );
              });
              held.set(message.index, message);
              applyInOrder();
            } catch (error) {
              reject(error instanceof Error ? error : Error(String(error)));
              stop();
            }
          });
          thread.on("error", (error: Error) => {
            reject(error);
            stop();
          });
          thread.on("exit", (code) =>
            code === 0
              ? resolve()
              : reject(
                  Error(
                    `A TypeScript analysis worker exited with code ${code}`,
                  ),
                ),
          );
        });
      }),
    );
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  signal?.throwIfAborted();
  if (next !== groups.length)
    throw Error("A parallel TypeScript analysis did not finish every group");
  return analysis.close();
}
