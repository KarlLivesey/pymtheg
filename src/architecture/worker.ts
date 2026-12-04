// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { errorMessage } from "../shared/error-message.js";
import { prepareHeadingIdentities } from "./heading-identities.js";
import { parentPort, workerData } from "node:worker_threads";
import { validateHistory } from "./history.js";
import { indexArchitecture } from "./model.js";
import type {
  ArchitectureWorkerInput,
  ArchitectureWorkerMessage,
} from "./runner.js";
const input = workerData as ArchitectureWorkerInput;
const post = (message: ArchitectureWorkerMessage) =>
  parentPort!.postMessage(message);
try {
  post({
    kind: "indexed",
    value: Array.isArray(input)
      ? indexArchitecture(input)
      : "kind" in input
        ? (() => {
            const documents = prepareHeadingIdentities(
              input.current,
              input.next,
            );
            return { documents, index: indexArchitecture(documents) };
          })()
        : validateHistory(input.archive),
  });
} catch (error) {
  post({ kind: "failed", message: errorMessage(error) });
}
