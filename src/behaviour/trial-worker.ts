// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { workerData, parentPort } from "node:worker_threads";
import { executeTrial, type TrialRequest } from "./trial.js";
parentPort!.postMessage(executeTrial(workerData as TrialRequest));
