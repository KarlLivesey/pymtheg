// SPDX-License-Identifier: MIT
import { Worker } from "node:worker_threads";
import type { HistoryEstimate } from "./history-estimate-worker.js";
import type { ArchitectureAccess } from "./access.js";

type Reply = { message: string } | { result: HistoryEstimate };

// One history scan at a time for each holder of a plan: a Studio session,
// across its tabs, or an MCP connection.
const pending = new WeakMap<ArchitectureAccess, Promise<void>>();

export function estimateHistory(
  architecture: ArchitectureAccess,
  signal: AbortSignal,
  progress?: (message: string) => void,
  keep?: number,
) {
  const previous = pending.get(architecture) ?? Promise.resolve();
  const scan = previous.then(() => {
    signal.throwIfAborted();
    const cancelled = new Uint8Array(new SharedArrayBuffer(1));
    const cancel = () => Atomics.store(cancelled, 0, 1);
    const worker = new Worker(
      new URL("./history-estimate-worker.js", import.meta.url),
      {
        workerData: { root: architecture.root, cancelled, keep },
      },
    );
    signal.addEventListener("abort", cancel, { once: true });
    return new Promise<HistoryEstimate>((resolve, reject) => {
      worker.on("message", (reply: Reply) => {
        if ("result" in reply) resolve(reply.result);
        else if (!signal.aborted) progress?.(reply.message);
      });
      worker.once("error", reject);
      worker.once("exit", () =>
        reject(Error("History preview stopped. Try again.")),
      );
    }).finally(() => signal.removeEventListener("abort", cancel));
  });
  pending.set(
    architecture,
    scan.then(
      () => {},
      () => {},
    ),
  );
  return scan;
}
