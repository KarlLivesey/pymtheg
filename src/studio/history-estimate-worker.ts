// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { compactHistory } from "../architecture/history-maintenance.js";
import { estimatePruning } from "../architecture/history-prune.js";

const { root, cancelled, keep } = workerData as {
  root: string;
  keep?: number;
  cancelled: Uint8Array;
};
const controller = new AbortController();
// A cancellation message cannot interrupt synchronous scans. Check
// between pieces so the transaction and any temporary snapshot close normally.
function check() {
  if (Atomics.load(cancelled, 0)) controller.abort();
}
check();
function report(message: string) {
  check();
  controller.signal.throwIfAborted();
  parentPort!.postMessage({ message });
}

async function estimate() {
  if (keep !== undefined)
    return estimatePruning(root, keep, controller.signal, report);
  let pieces = 0;
  return compactHistory(root, false, controller.signal, () => {
    check();
    if (++pieces % 128 === 0)
      report(
        `Checking compression… ${pieces.toLocaleString("en-GB")} pieces of history scanned.`,
      );
  });
}

export type HistoryEstimate = Awaited<ReturnType<typeof estimate>>;
parentPort!.postMessage({ result: await estimate() });
