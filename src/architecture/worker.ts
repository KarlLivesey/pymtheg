// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { errorMessage } from "../shared/error-message.js";
import { parentPort, workerData } from "node:worker_threads";
import { architectureWork } from "./worker-work.js";
import type {
  ArchitectureWorkerInput,
  ArchitectureWorkerMessage,
} from "./runner.js";
const input = workerData as ArchitectureWorkerInput;
const post = (message: ArchitectureWorkerMessage) =>
  parentPort!.postMessage(message);
try {
  post({ kind: "indexed", value: architectureWork(input) });
} catch (error) {
  post({ kind: "failed", message: errorMessage(error) });
}
