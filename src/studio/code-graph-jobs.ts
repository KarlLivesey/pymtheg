// SPDX-License-Identifier: MIT
// Studio's side of the code graph worker: one worker per Studio server,
// started on the first read, answering one request at a time in order.
import { Worker } from "node:worker_threads";
import { RequestError } from "../shared/request-error.js";
import type { NodeRef } from "../graph/store-view.js";
import type { FolderOrder } from "../shared/code-folder.js";
import type { UsesQuery } from "../graph/uses.js";
import type { SearchScope } from "./code-graph-detail.js";

export type CodeGraphRequest =
  | { op: "status"; existsOnly?: boolean }
  | {
      op: "folder" | "folder-links";
      dir: string;
      offset: number;
      anchor: string;
      /** Go on into a folder that is all there is, to where there is a choice. */
      enter: boolean;
    }
  /** Which files below a folder could not be read whole. */
  | { op: "not-read"; under: string }
  /** What a folder's page says of its code. */
  | { op: "folder-page"; under: string; offset: number; order: FolderOrder }
  | { op: "file"; path: string; page: number; anchor: string }
  /** The text of a file, and what there is to say of its declarations. */
  | { op: "file-text" | "file-names"; path: string }
  /** What uses a file or folder, and what it uses. */
  | { op: "file-ties" | "folder-ties"; path: string }
  | { op: "source"; id: string }
  | { op: "may-use"; id: string; under: string; named: boolean }
  | ({ op: "uses"; id: string } & UsesQuery)
  | { op: "lines"; path: string; line: number }
  | { op: "detail"; node: NodeRef; includeSource?: boolean }
  /** The declaration that a drawing has in place of this one. */
  | { op: "drawn-in"; id: string }
  | { op: "search"; text: string; scope: SearchScope; path: string }
  | { op: "focus"; id: string; direction: "out" | "in"; depth: number }
  | { op: "path"; from: string; to: string; depth: number };

// Keep cancellation per caller, outside the request used as the cache key.
// A second worker message could only run after the synchronous read finished.
export interface CodeGraphJob {
  id: number;
  request: CodeGraphRequest;
  cancelled: Uint8Array;
}

export interface CodeGraphJobs {
  root: string;
  worker: Worker | null;
  /** From then on nothing is read: a worker begun later would be ended by
   * nobody, and keep the process. */
  closed: boolean;
  next: number;
  pending: Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >;
}

export function codeGraphJobs(root: string): CodeGraphJobs {
  return { root, worker: null, closed: false, next: 0, pending: new Map() };
}

function started(jobs: CodeGraphJobs): Worker {
  if (jobs.worker) return jobs.worker;
  const worker = new Worker(
    new URL("./code-graph-worker.js", import.meta.url),
    { workerData: { root: jobs.root } },
  );
  worker.unref();
  worker.on(
    "message",
    (message: {
      id: number;
      result?: unknown;
      error?: string;
      status?: number;
    }) => {
      const job = jobs.pending.get(message.id);
      const { error, status } = message;
      if (error === undefined) job?.resolve(message.result);
      else job?.reject(status ? new RequestError(status, error) : Error(error));
    },
  );
  const fail = (error: Error) => {
    if (jobs.worker === worker) jobs.worker = null;
    for (const job of jobs.pending.values()) job.reject(error);
    jobs.pending.clear();
  };
  worker.on("error", fail);
  worker.on("exit", () => fail(Error("The code graph reader stopped")));
  jobs.worker = worker;
  return worker;
}

export async function readCodeGraph(
  jobs: CodeGraphJobs,
  request: CodeGraphRequest,
  signal: AbortSignal,
): Promise<unknown> {
  if (signal.aborted) return;
  if (jobs.closed) throw new RequestError(503, "Studio is closing");
  const worker = started(jobs);
  const id = jobs.next++;
  const cancelled = new Uint8Array(new SharedArrayBuffer(1));
  const cancel = () => {
    Atomics.store(cancelled, 0, 1);
    jobs.pending.get(id)?.resolve(undefined);
  };
  try {
    return await new Promise((resolve, reject) => {
      jobs.pending.set(id, { resolve, reject });
      signal.addEventListener("abort", cancel);
      worker.postMessage({ id, request, cancelled } satisfies CodeGraphJob);
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    jobs.pending.delete(id);
  }
}

export async function closeCodeGraph(jobs: CodeGraphJobs): Promise<void> {
  const worker = jobs.worker;
  jobs.closed = true;
  jobs.worker = null;
  if (worker) await worker.terminate();
}
