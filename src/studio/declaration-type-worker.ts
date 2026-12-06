// SPDX-License-Identifier: MIT
// The worker that parses a project's types for the declaration type picker,
// off Studio's event loop.
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { errorMessage } from "../shared/error-message.js";
import { declarationTypeInventory } from "./declaration-type-inventory.js";
import type {
  DeclarationTypeWorkerData,
  DeclarationTypeWorkerMessage,
} from "./declaration-type-runner.js";

const data = workerData as DeclarationTypeWorkerData;
const post = (message: DeclarationTypeWorkerMessage) =>
  parentPort!.postMessage(message);
try {
  post({ kind: "ready" });
  post({
    result: declarationTypeInventory(data.root, data.inputs, data.warnings),
  });
} catch (error) {
  post({ error: errorMessage(error) });
}
