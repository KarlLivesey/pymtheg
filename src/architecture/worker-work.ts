// SPDX-License-Identifier: MIT
/** The architecture indexing work, run in the worker thread or, when small, in-process. */
import { prepareHeadingIdentities } from "./heading-identities.js";
import { validateHistory } from "./history.js";
import { indexArchitecture } from "./model.js";
import type { ArchitectureWorkerInput } from "./runner.js";

export function architectureWork(input: ArchitectureWorkerInput): unknown {
  if (Array.isArray(input)) return indexArchitecture(input);
  if ("kind" in input) {
    const documents = prepareHeadingIdentities(input.current, input.next);
    return { documents, index: indexArchitecture(documents) };
  }
  return validateHistory(input.archive);
}
