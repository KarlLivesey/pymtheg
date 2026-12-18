// SPDX-License-Identifier: MIT
/** The architecture indexing work, run in the worker thread or, when small, in-process. */
import { prepareHeadingIdentities } from "./heading-identities.js";
import { historySummary, validateHistory } from "./history.js";
import { settleIndexCache, threadIndexCache } from "./index-cache.js";
import { indexArchitecture } from "./model.js";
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
        input.linked && new Set(input.linked),
      );
      // A save is indexed and checked where it is saved (prepared-save.ts).
      if (input.save) return { documents };
      return {
        documents,
        index: indexArchitecture(
          documents,
          { measureCapacity: !!input.measureCapacity },
          cache,
        ),
      };
    }
    const archive = validateHistory(input.archive);
    return input.inspect ? historySummary(archive) : archive;
  } finally {
    settleIndexCache(cache);
  }
}
