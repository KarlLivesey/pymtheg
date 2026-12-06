// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { parentPort } from "node:worker_threads";
import { workerJob } from "../shared/worker-job.js";
import { lower } from "./model.js";
import type { ProjectIR } from "../semantic/core.js";
const data = await workerJob<{
  ir: ProjectIR;
  entry: string;
  scope: unknown;
}>();
try {
  parentPort!.postMessage(lower(data.ir, data.entry, data.scope));
} catch (e) {
  parentPort!.postMessage({ kind: "incomplete", reasons: [String(e)] });
}
