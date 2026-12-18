// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { compactHistory } from "../architecture/history-maintenance.js";

const { root, cancelled } = workerData as {
  root: string;
  cancelled: Uint8Array;
};
const controller = new AbortController();
// A cancellation message cannot interrupt synchronous compression. Check
// between pieces so the transaction and any temporary snapshot close normally.
function check() {
  if (Atomics.load(cancelled, 0)) controller.abort();
}
check();
let pieces = 0;
const result = await compactHistory(root, false, controller.signal, () => {
  check();
  if (++pieces % 128 === 0) parentPort!.postMessage({ pieces });
});
parentPort!.postMessage({ result });
