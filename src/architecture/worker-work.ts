// SPDX-License-Identifier: MIT
/** The architecture indexing work, run in the worker thread or, when small, in-process. */
import { prepareHeadingIdentities } from "./heading-identities.js";
import { validateHistory } from "./history.js";
import { settleIndexCache, threadIndexCache } from "./index-cache.js";
import { indexArchitecture } from "./model.js";
import { prepareSave } from "./prepared-save.js";
import type { ArchitectureWorkerInput } from "./runner.js";

export function architectureWork(input: ArchitectureWorkerInput): unknown {
  // Per-document results are kept between pieces of work on this thread,
  // so documents that did not change are not indexed again.
  const cache = threadIndexCache;
  try {
    if (Array.isArray(input)) return indexArchitecture(input, {}, cache);
    if ("kind" in input) {
      const documents = prepareHeadingIdentities(
        input.current,
        input.next,
        cache,
      );
      const index = indexArchitecture(documents, {}, cache);
      if (!input.save) return { documents, index };
      // The head from the kept per-document results: only changed
      // documents are indexed again.
      const head = input.current.length
        ? indexArchitecture(input.current, {}, cache)
        : null;
      return { documents, save: prepareSave(head, index, documents) };
    }
    return validateHistory(input.archive);
  } finally {
    settleIndexCache(cache);
  }
}
