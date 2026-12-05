// SPDX-License-Identifier: MIT
// One module's analysis input, read by path in pages: the run's held parse
// record of a path where it holds one (C-53), the stored record otherwise.
import { compare } from "./identity.js";
import { filesAt, summaries } from "./indexer-common.js";
import {
  heldModulePaths,
  heldRecordsAt,
  type ParseStaging,
} from "./indexer-staging.js";
import type { AnalysisInput, GraphFile, GraphStorage } from "./types.js";

/** Records are read and handled this many paths at a time. */
export const ANALYSIS_PAGE = 256;

/** Splits `items` into pages of `ANALYSIS_PAGE`, in order. */
export function* pages<T>(items: readonly T[]): Generator<T[]> {
  for (let start = 0; start < items.length; start += ANALYSIS_PAGE)
    yield items.slice(start, start + ANALYSIS_PAGE);
}

/**
 * The input of `module` over its claimed paths: every claimed path the run
 * holds a parse record for or the store has a record at.
 */
export async function analysisInput(
  store: GraphStorage,
  staging: ParseStaging,
  module: string,
  claimed: readonly string[],
): Promise<AnalysisInput & { held: ReadonlySet<string> }> {
  const held = new Set(heldModulePaths(staging, module));
  const stored = new Set((await summaries(store)).map((file) => file.path));
  const paths = claimed
    .filter((path) => held.has(path) || stored.has(path))
    .sort(compare);
  return {
    paths,
    held,
    read: async (wanted) => {
      const fromStore = wanted.filter((path) => !held.has(path));
      const records: GraphFile[] = [
        ...heldRecordsAt(
          staging,
          wanted.filter((path) => held.has(path)),
        ),
        ...(fromStore.length ? await filesAt(store, fromStore) : []),
      ];
      return records.sort((a, b) => compare(a.path, b.path));
    },
  };
}
