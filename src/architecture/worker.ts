// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { errorMessage } from "../shared/error-message.js";
import { parentPort } from "node:worker_threads";
import { architectureWork } from "./worker-work.js";
import type {
  ArchitectureWorkerInput,
  ArchitectureWorkerMessage,
} from "./runner.js";
const post = (message: ArchitectureWorkerMessage) =>
  parentPort!.postMessage(message);
// Pieces of work arrive one at a time; the per-document index results of
// each are kept for the next (`index-cache.ts`).
parentPort!.on(
  "message",
  ({ id, data }: { id: number; data: ArchitectureWorkerInput }) => {
    try {
      post({ id, kind: "indexed", value: architectureWork(data) });
    } catch (error) {
      post({ id, kind: "failed", message: errorMessage(error) });
    }
  },
);
