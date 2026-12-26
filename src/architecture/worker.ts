// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { errorMessage, validationIssues } from "../shared/error-message.js";
import { RequestError } from "../shared/request-error.js";
import { parentPort } from "node:worker_threads";
import { architectureWork } from "./worker-work.js";
import type { ArchitectureWorkerMessage } from "./runner.js";
import {
  heldAfter,
  holdDocuments,
  noHeldDocuments,
  postOutput,
  receiveInput,
  staleReferences,
  type PostedInput,
} from "./worker-documents.js";
const post = (message: ArchitectureWorkerMessage) =>
  parentPort!.postMessage(message);
// Pieces of work arrive one at a time; the per-document index results of
// each are kept for the next (`index-cache.ts`), and so are the documents
// it answered with (`worker-documents.ts`).
let held = noHeldDocuments();
parentPort!.on(
  "message",
  ({
    id,
    piece,
    data: posted,
  }: {
    id: number;
    piece: number | null;
    data: PostedInput;
  }) => {
    try {
      const data = receiveInput(posted, piece, held);
      const value = architectureWork(data);
      held = holdDocuments(id, heldAfter(data, value));
      post({ id, kind: "indexed", value: postOutput(data, value) });
    } catch (error) {
      const refused =
        error instanceof RequestError
          ? error.status
          : validationIssues(error) && 400;
      post({
        id,
        kind: "failed",
        message: errorMessage(error),
        ...(refused ? { refused } : {}),
        ...(error instanceof Error && error.message === staleReferences
          ? { stale: true as const }
          : {}),
      });
    }
  },
);
