// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { workerData, parentPort } from "node:worker_threads";
import { tryFlow } from "./trial.js";
import type { TrialRequest } from "./trial-runner.js";
const { ir, entry, inputs, scope } = workerData as TrialRequest;
parentPort!.postMessage(tryFlow(ir, entry, inputs, undefined, scope));
