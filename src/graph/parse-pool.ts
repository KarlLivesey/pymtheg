// SPDX-License-Identifier: MIT
// Parsing many files on worker threads, for a module whose parse is a
// function of the source alone (`LanguageModule.parseMany`). Each worker
// loads the module's parse function once; files go out a few at a time per
// worker and the outcomes come back in the order the sources were given, so
// the indexer stores exactly what a parse in this thread would.
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { ParseOutcome, SourceInput } from "./types.js";

/** Files a worker parses at once is at most this many, so few wait unparsed. */
const IN_FLIGHT_PER_WORKER = 4;
/** A worker is worth starting only for this many files. */
const FILES_PER_WORKER = 32;
/** The most workers one batch starts: parsing is a small share past this. */
const MAX_WORKERS = 8;

export type ParseRequest = { id: number; path: string; text: string };
export type ParseReply = { id: number } & ParseOutcome;
export type ParseWorkerData = { entry: string; name: string };

/**
 * The outcomes of `name` exported by the module at `entry`, for each source
 * in order. Stops (and ends every worker) when `signal` aborts or the
 * caller stops iterating.
 */
export async function* parseInWorkers(
  entry: URL,
  name: string,
  sources: readonly SourceInput[],
  signal?: AbortSignal,
): AsyncGenerator<ParseOutcome> {
  const count = Math.max(
    1,
    Math.min(
      MAX_WORKERS,
      Math.floor(availableParallelism() / 2),
      Math.ceil(sources.length / FILES_PER_WORKER),
    ),
  );
  /** Outcomes that arrived before their turn, by source index. */
  const arrived = new Map<number, ParseOutcome>();
  let failure: Error | undefined;
  /** Wakes the consumer when an outcome arrives or a worker fails. */
  let wake: (() => void) | undefined;
  const notify = () => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };
  let sent = 0;
  const workers: Worker[] = [];
  const busy = new Map<Worker, number>();
  const send = (worker: Worker) => {
    while (sent < sources.length && busy.get(worker)! < IN_FLIGHT_PER_WORKER) {
      const { path, text } = sources[sent]!;
      worker.postMessage({ id: sent++, path, text } satisfies ParseRequest);
      busy.set(worker, busy.get(worker)! + 1);
    }
  };
  const onAbort = () => {
    failure ??=
      signal!.reason instanceof Error ? signal!.reason : Error("aborted");
    notify();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL("./parse-worker.js", import.meta.url), {
        workerData: { entry: entry.href, name } satisfies ParseWorkerData,
      });
      workers.push(worker);
      busy.set(worker, 0);
      worker.on("message", ({ id, ...outcome }: ParseReply) => {
        arrived.set(id, outcome);
        busy.set(worker, busy.get(worker)! - 1);
        send(worker);
        notify();
      });
      worker.on("error", (error) => {
        failure ??= error;
        notify();
      });
      worker.on("exit", (code) => {
        if (code !== 0)
          failure ??= Error(`A parse worker exited with code ${code}`);
        notify();
      });
      send(worker);
    }
    for (let next = 0; next < sources.length; next++) {
      while (!arrived.has(next)) {
        if (failure) throw failure;
        await new Promise<void>((resolve) => (wake = resolve));
      }
      const outcome = arrived.get(next)!;
      arrived.delete(next);
      yield outcome;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}
