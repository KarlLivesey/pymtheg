// SPDX-License-Identifier: MIT
// One module's analysis input, read by path in pages: the run's held parse
// record of a path where it holds one (C-53), the stored record otherwise.
import { compare } from "./identity.js";
import { filesAt, summaries } from "./indexer-common.js";
import {
  heldAsObjects,
  heldModulePaths,
  heldRecordsAt,
  stagedResultPages,
  stagedResultPaths,
  type ParseStaging,
} from "./indexer-staging.js";
import type {
  AnalysisInput,
  AnalyzedFile,
  FactsText,
  GraphFile,
  GraphStorage,
} from "./types.js";

/** Records are read and handled this many paths at a time. */
export const ANALYSIS_PAGE = 256;

/**
 * Splits `items` into pages of `ANALYSIS_PAGE`, in order, iterating them as
 * it goes: a value that is no list fails where iterating it did.
 */
export function* pages<T>(items: Iterable<T>): Generator<T[]> {
  let page: T[] = [];
  for (const item of items) {
    page.push(item);
    if (page.length === ANALYSIS_PAGE) {
      yield page;
      page = [];
    }
  }
  if (page.length) yield page;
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
    ...(paths.length === held.size && heldAsObjects(staging, module)
      ? { atHand: true as const }
      : {}),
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
    readFacts: async (wanted) => {
      const fromStore = wanted.filter((path) => !held.has(path));
      const asText = (records: readonly GraphFile[]): FactsText[] =>
        records.map(({ path, module, result }) => ({
          path,
          module,
          result: JSON.stringify(result),
        }));
      const facts: FactsText[] = [
        ...asText(
          heldRecordsAt(
            staging,
            wanted.filter((path) => held.has(path)),
          ),
        ),
        ...(!fromStore.length
          ? []
          : store.factsTextAt
            ? await store.factsTextAt(fromStore)
            : asText(await filesAt(store, fromStore))),
      ];
      return facts.sort((a, b) => compare(a.path, b.path));
    },
  };
}

/** A module's analysis results: the paths it answered, and the results a page at a time. */
export interface AnalysisResults {
  readonly paths: () => string[];
  readonly pages: () => Iterable<AnalyzedFile[]>;
  /** `pages`, the last time: each may go once the next is asked for. */
  readonly takePages: () => Iterable<AnalyzedFile[]>;
}
/** Results the module returned, iterated where they are used, as before. */
export const returnedResults = (
  items: Iterable<AnalyzedFile>,
): AnalysisResults => ({
  paths: () => [...items].map((item) => item.path),
  pages: () => pages(items),
  takePages: () => pages(items),
});
/** Results the module emitted, staged one file at a time. */
export const emittedResults = (
  staging: ParseStaging,
  module: string,
): AnalysisResults => ({
  paths: () => stagedResultPaths(staging, module),
  pages: () => stagedResultPages(staging, module, ANALYSIS_PAGE),
  takePages: () => stagedResultPages(staging, module, ANALYSIS_PAGE, true),
});
