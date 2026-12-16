// SPDX-License-Identifier: MIT
// Studio's side of the code graph worker: one worker per Studio server,
// started on the first read, answering one request at a time in order.
import { Worker } from "node:worker_threads";
import type { NodeRef, SearchScope } from "./code-graph-detail.js";

export type CodeGraphRequest =
  | { op: "status"; existsOnly?: boolean }
  | { op: "folder"; dir: string }
  | { op: "folder-links"; dir: string }
  | { op: "file"; path: string }
  | { op: "source"; id: string }
  | { op: "detail"; node: NodeRef; includeSource?: boolean }
  | { op: "search"; text: string; scope: SearchScope; path: string }
  | { op: "focus"; id: string; direction: "out" | "in"; depth: number }
  | { op: "path"; from: string; to: string };

export interface CodeGraphJobs {
  root: string;
  worker: Worker | null;
  next: number;
  pending: Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >;
}

export function codeGraphJobs(root: string): CodeGraphJobs {
  return { root, worker: null, next: 0, pending: new Map() };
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
    (message: { id: number; result?: unknown; error?: string }) => {
      const job = jobs.pending.get(message.id);
      jobs.pending.delete(message.id);
      if (message.error !== undefined) job?.reject(Error(message.error));
      else job?.resolve(message.result);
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

export function readCodeGraph(
  jobs: CodeGraphJobs,
  request: CodeGraphRequest,
): Promise<unknown> {
  const worker = started(jobs);
  const id = jobs.next++;
  return new Promise((resolve, reject) => {
    jobs.pending.set(id, { resolve, reject });
    worker.postMessage({ id, request });
  });
}

export async function closeCodeGraph(jobs: CodeGraphJobs): Promise<void> {
  const worker = jobs.worker;
  jobs.worker = null;
  if (worker) await worker.terminate();
}
