// SPDX-License-Identifier: MIT
/**
 * Parses a module's files in worker threads when the module's `parse` reads
 * its input alone (`parsesAlone`) and the run has many of them. Each worker
 * loads the module as discovery does (parse-worker.ts) and takes batches
 * from a shared queue; the results come back in the files' order, so the run
 * stages exactly what a parse in this thread would.
 */
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { LanguageModule, ParseResult, SourceInput } from "./types.js";

/** A file's parse: its result, or the message `parse` threw. */
export type ParseOutcome = { result: ParseResult } | { error: string };

/** Below this many files the workers' start-up costs more than they save. */
export const PARALLEL_PARSE_FILES = 200;
const BATCH = 32;
const MAX_WORKERS = 8;

/** Whether `module` (or the module a phase tracker wraps) is the production
 * module discovery loads, as a worker loads it, whose `parse` reads its
 * input alone. */
export async function parsesInWorkers(module: LanguageModule) {
  const base = module.wraps?.module ?? module;
  if (!base.parsesAlone || !base.parse) return false;
  const { discoverLanguages } = await import("./registry.js");
  const production = (await discoverLanguages()).modules.find(
    (item) => item.id === base.id,
  );
  return production?.parse === base.parse;
}

export async function parseInWorkers(
  moduleId: string,
  files: readonly SourceInput[],
  signal?: AbortSignal,
  /** Called for each file as its batch is answered. */
  parsed?: (index: number) => void,
): Promise<ParseOutcome[]> {
  signal?.throwIfAborted();
  const outcomes: ParseOutcome[] = new Array<ParseOutcome>(files.length);
  let next = 0;
  const count = Math.max(
    1,
    Math.min(
      MAX_WORKERS,
      availableParallelism() - 1,
      Math.ceil(files.length / (BATCH * 2)),
    ),
  );
  const workers: Worker[] = [];
  const stop = () => {
    for (const worker of workers) void worker.terminate();
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    await Promise.all(
      Array.from({ length: count }, () => {
        const worker = new Worker(
          new URL("./parse-worker.js", import.meta.url),
          {
            workerData: { moduleId },
          },
        );
        workers.push(worker);
        return new Promise<void>((resolve, reject) => {
          let start = 0;
          let finished = false;
          const send = () => {
            if (next >= files.length) {
              finished = true;
              void worker.terminate();
              return resolve();
            }
            start = next;
            next = Math.min(files.length, next + BATCH);
            worker.postMessage(files.slice(start, next));
          };
          worker.on("message", (batch: ParseOutcome[]) => {
            try {
              batch.forEach((outcome, i) => {
                outcomes[start + i] = outcome;
                parsed?.(start + i);
              });
            } catch (error) {
              return reject(
                error instanceof Error ? error : Error(String(error)),
              );
            }
            send();
          });
          worker.once("error", reject);
          // Stopped before its last batch was answered: never a partial run.
          worker.once("exit", (code) => {
            if (!finished)
              reject(
                signal?.aborted && signal.reason instanceof Error
                  ? signal.reason
                  : Error(
                      signal?.aborted
                        ? "Parsing was cancelled"
                        : `A parse worker stopped (exit ${code})`,
                    ),
              );
          });
          send();
        });
      }),
    );
  } finally {
    signal?.removeEventListener("abort", stop);
    stop();
  }
  signal?.throwIfAborted();
  return outcomes;
}
