// SPDX-License-Identifier: MIT
import { z } from "zod";
import { documentSchema } from "./schema.js";
import { maxStoredDocuments, documentCountsWithinLimits } from "./limits.js";
import { historySchema } from "./history.js";
import { Worker } from "node:worker_threads";
import { architectureWork } from "./worker-work.js";
import { indexSchema, type ArchitectureDocument } from "./model.js";
/** Work posted to the architecture worker thread. */
export type ArchitectureWorkerInput =
  | ArchitectureDocument[]
  | {
      kind: "prepare";
      current: ArchitectureDocument[];
      next: ArchitectureDocument[];
    }
  | { archive: unknown };
/** Messages posted back by the architecture worker thread. */
export type ArchitectureWorkerMessage =
  | { id: number; kind: "indexed"; value: unknown }
  | { id: number; kind: "failed"; message: string };
export function indexInWorker(
  documents: ArchitectureDocument[],
  signal: AbortSignal,
) {
  return runArchitectureWorker(documents, signal, indexSchema);
}
export function prepareAndIndexInWorker(
  current: ArchitectureDocument[],
  next: ArchitectureDocument[],
  signal: AbortSignal,
) {
  return runArchitectureWorker(
    { kind: "prepare", current, next },
    signal,
    z
      .object({
        documents: z
          .array(documentSchema)
          .min(1)
          .max(maxStoredDocuments)
          .refine(documentCountsWithinLimits),
        index: indexSchema,
      })
      .strict(),
  );
}
export function historyInWorker(archive: unknown, signal: AbortSignal) {
  return runArchitectureWorker({ archive }, signal, historySchema);
}
/** Below this much document text (in characters), indexing in-process costs less than
 * starting a worker thread; larger work keeps the thread (and its memory
 * limit) so the caller's thread stays responsive. History archives always
 * use the thread. */
const inlineCharacters = 1024 * 1024;
function inputCharacters(data: ArchitectureWorkerInput): number | null {
  const documents = Array.isArray(data)
    ? data
    : "kind" in data
      ? [...data.current, ...data.next]
      : null;
  if (!documents) return null;
  let characters = 0;
  for (const d of documents) characters += d.text.length;
  return characters;
}
function runArchitectureWorker<T>(
  data: ArchitectureWorkerInput,
  signal: AbortSignal,
  schema: { parse: (value: unknown) => T },
): Promise<T> {
  const characters = inputCharacters(data);
  if (characters !== null && characters <= inlineCharacters) {
    if (signal.aborted)
      return Promise.reject(Error("Architecture import cancelled"));
    try {
      return Promise.resolve(schema.parse(architectureWork(data)));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : Error(String(error)),
      );
    }
  }
  return runInWorker(data, signal, schema);
}

/** The architecture worker kept between pieces of work, so its per-document
 * index results (`index-cache.ts`) are reused by the next save. It works on
 * one piece at a time, in the order sent, and holds the process open only
 * while a piece is pending, and ends once it has been idle for
 * `idleMs`, so its kept results serve a run of edits but are not held
 * while nothing is edited. A cancelled piece is answered at once; the
 * worker (and its kept results) is ended only when nothing else is pending
 * on it, so another caller's work is never lost to a cancellation. */
interface SharedWorker {
  worker: Worker;
  pending: number;
  next: number;
  idle: NodeJS.Timeout | null;
}
const idleMs = 30_000;
let shared: SharedWorker | null = null;

function sharedWorker(): SharedWorker {
  if (shared) return shared;
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  worker.unref();
  const state: SharedWorker = { worker, pending: 0, next: 0, idle: null };
  const forget = () => {
    if (shared === state) shared = null;
  };
  worker.on("error", forget);
  worker.on("exit", forget);
  return (shared = state);
}

function runInWorker<T>(
  data: ArchitectureWorkerInput,
  signal: AbortSignal,
  schema: { parse: (value: unknown) => T },
): Promise<T> {
  if (signal.aborted)
    return Promise.reject(Error("Architecture import cancelled"));
  const state = sharedWorker(),
    { worker } = state,
    id = state.next++;
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    const done = (error: Error | null, value?: T) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      worker.off("message", message);
      worker.off("error", failed);
      worker.off("exit", exited);
      if (--state.pending === 0) {
        worker.unref();
        state.idle = setTimeout(() => {
          if (shared === state) shared = null;
          void worker.terminate();
        }, idleMs);
        state.idle.unref();
      }
      if (error) reject(error);
      else resolve(value!);
    };
    const abort = () => {
      done(Error("Architecture import cancelled"));
      if (state.pending === 0) {
        if (shared === state) shared = null;
        void worker.terminate();
      }
    };
    const message = (reply: ArchitectureWorkerMessage) => {
      if (reply.id !== id) return;
      if (reply.kind === "indexed") {
        try {
          done(null, schema.parse(reply.value));
        } catch (error) {
          done(Error("Invalid architecture worker output: " + String(error)));
        }
      } else done(Error(reply.message || "Architecture indexing failed"));
    };
    const failed = (error: Error) => done(error);
    const exited = (code: number) =>
      done(Error("Architecture worker exited " + code));
    worker.on("message", message);
    worker.on("error", failed);
    worker.on("exit", exited);
    signal.addEventListener("abort", abort, { once: true });
    if (state.idle) clearTimeout(state.idle);
    state.idle = null;
    if (state.pending++ === 0) worker.ref();
    worker.postMessage({ id, data });
  });
}
