// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { compactHistory } from "../architecture/history-maintenance.js";
import { pruneHistory } from "../architecture/history-prune.js";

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
  if (keep !== undefined) {
    // Never send a confirmation token to Studio. Only the CLI can apply.
    const { revisions, protection, reclaimableBytes } = await pruneHistory(
      root,
      keep,
      undefined,
      controller.signal,
      report,
    );
    return { keep, revisions, protection, reclaimableBytes };
  }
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
