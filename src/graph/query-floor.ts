// SPDX-License-Identifier: MIT
/**
 * What a query derives from inputs that have not changed since the previous
 * query in this process, kept so a large project's query does not repeat
 * work over every file:
 *
 * - the parsed completion record, under the store file's identity and its
 *   completion sequence (any graph write removes the record; each
 *   publication advances it; a copied store has the same sequence);
 * - the project's ignore rules and the completion fingerprint, under the
 *   auto-sync snapshot as well (any notice gives a new one).
 *
 * Each is computed again when its key differs or is absent (a walked tree,
 * no completion). One entry each: queries in a process follow one tree.
 */
import {
  readCheckpoint,
  type CommandCheckpoint,
} from "./command-checkpoint.js";
import type { SourceFilter } from "./source-filter.js";
import * as graphStore from "./store.js";
import type { SqliteGraphStore } from "./store.js";
import { count } from "./work.js";

let checkpointKept:
  | { key: string; checkpoint: CommandCheckpoint | null }
  | undefined;
let filterKept: { key: string; filter: SourceFilter } | undefined;
let fingerprintKept: { key: string; value: string } | undefined;

/** The store's completion record, parsed once per published record. */
export function keptCheckpoint(
  store: SqliteGraphStore | null,
): CommandCheckpoint | null {
  const key = completionKey(store);
  if (key === undefined) return readCheckpoint(store);
  if (checkpointKept?.key === key) count("query.kept.checkpoint");
  else checkpointKept = { key, checkpoint: readCheckpoint(store) };
  return checkpointKept.checkpoint;
}

/** The completion key `keptCheckpoint` would use, or undefined: none for
 * a store with no file of its own (in memory, or replaced while opened). */
export function completionKey(store: SqliteGraphStore | null) {
  if (store?.fileKey === undefined) return undefined;
  const sequence = graphStore.completionSequence(store);
  return sequence !== null
    ? `${store.fileKey}\u0000${store.projectId}\u0000${sequence}`
    : undefined;
}

/** The ignore rules for `root`, loaded once per auto-sync snapshot. */
export async function keptFilter(
  root: string,
  snapshotKey: string | undefined,
  load: () => Promise<SourceFilter>,
): Promise<SourceFilter> {
  if (snapshotKey === undefined) return load();
  const key = `${root}\u0000${snapshotKey}`;
  if (filterKept?.key === key) count("query.kept.filter");
  else filterKept = { key, filter: await load() };
  return filterKept.filter;
}

/** A fingerprint under `key` (undefined: computed every time). */
export function keptFingerprint(
  key: string | undefined,
  compute: () => string,
): string {
  if (key === undefined) return compute();
  if (fingerprintKept?.key === key) count("query.kept.fingerprint");
  else fingerprintKept = { key, value: compute() };
  return fingerprintKept.value;
}
