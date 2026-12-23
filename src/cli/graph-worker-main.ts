// SPDX-License-Identifier: MIT
// C-50: the production entry of the CLI's graph worker (graph-runner.ts).
import "./quiet-warnings.js";
import { workerData } from "node:worker_threads";
import { serveGraphRequest, type GraphWorkerData } from "./graph-worker.js";

const { request, control, childGroups, progress, settles } =
  workerData as GraphWorkerData;
await serveGraphRequest(request, control, {}, childGroups, progress, settles);
