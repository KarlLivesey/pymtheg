// SPDX-License-Identifier: MIT
import * as graphStore from "./store.js";
import type { SqliteGraphStore } from "./store.js";
import type { CapturedPath } from "./command-snapshot.js";
import type { ToolchainState } from "./command-toolchain.js";
import { recordSchema } from "./store-command-record.js";
import { recordFingerprint } from "./command-fingerprint.js";
// v3: stored as a header and path-keyed rows (store-command-record.ts),
// fingerprinted by chunks (command-fingerprint.ts); an older record reads
// as no completion, and the next sync publishes v3.
export const checkpointSchema = recordSchema;
export interface CommandMetadata {
  files: ReturnType<typeof graphStore.fileInventory>;
  contexts: ReturnType<typeof graphStore.contextInventory>;
  counts: ReturnType<typeof graphStore.counts>;
}
export interface CommandCheckpoint extends CommandMetadata {
  schema: typeof checkpointSchema;
  projectId: string;
  fingerprint: string;
  inventory: CapturedPath[];
  configuration: unknown;
  settings: unknown;
  toolchain?: ToolchainState;
}
export const zeroCounts = () => ({
  files: 0,
  symbols: 0,
  links: 0,
  failed: 0,
  partial: 0,
  unresolved: 0,
  library: 0,
});
export function readMetadata(
  store: SqliteGraphStore | null,
  readCounts = graphStore.counts,
): CommandMetadata {
  return {
    files: store ? graphStore.fileInventory(store) : [],
    contexts: store ? graphStore.contextInventory(store) : [],
    counts: store ? readCounts(store) : zeroCounts(),
  };
}
/** Only a small metadata record is read on the warm path, never graph_files.body. */
export function readCheckpoint(
  store: SqliteGraphStore | null,
): CommandCheckpoint | null {
  try {
    return checkpointFrom(
      store ? graphStore.graphCommandState(store) : undefined,
      store?.projectId,
    );
  } catch {
    return null;
  }
}
/** A recorded completion that is well formed and belongs to the project. */
export function checkpointFrom(
  recorded: unknown,
  projectId: string | undefined,
): CommandCheckpoint | null {
  // A decoded record is shared and never changed (graphCommandState), so
  // its check, a whole-tree fingerprint, is made once per project.
  if (typeof recorded !== "object" || recorded === null)
    return checkedFrom(recorded, projectId);
  let checked = checkedRecords.get(recorded);
  if (!checked)
    checkedRecords.set(
      recorded,
      (checked = new Map<string | undefined, CommandCheckpoint | null>()),
    );
  if (!checked.has(projectId))
    checked.set(projectId, checkedFrom(recorded, projectId));
  return checked.get(projectId)!;
}
const checkedRecords = new WeakMap<
  object,
  Map<string | undefined, CommandCheckpoint | null>
>();
/**
 * C-62: the record a run has just published, as `graphCommandState` decoded
 * its stored text, checked by the fingerprint the run made of the values it
 * wrote in that text (`runCommandIndex`), not by hashing the tree again.
 */
export function keepChecked(
  recorded: unknown,
  projectId: string | undefined,
  written: string,
): void {
  if (
    typeof recorded !== "object" ||
    recorded === null ||
    (recorded as Partial<CommandCheckpoint>).fingerprint !== written
  )
    return;
  let checked = checkedRecords.get(recorded);
  if (!checked)
    checkedRecords.set(
      recorded,
      (checked = new Map<string | undefined, CommandCheckpoint | null>()),
    );
  if (!checked.has(projectId))
    checked.set(projectId, checkedFrom(recorded, projectId, written));
}
function checkedFrom(
  recorded: unknown,
  projectId: string | undefined,
  written?: string,
): CommandCheckpoint | null {
  try {
    const value = recorded as Partial<CommandCheckpoint> | null;
    if (
      !value ||
      value.schema !== checkpointSchema ||
      value.projectId !== projectId ||
      typeof value.fingerprint !== "string" ||
      !Array.isArray(value.inventory) ||
      !Array.isArray(value.files) ||
      !Array.isArray(value.contexts) ||
      !value.counts
    )
      return null;
    if (
      !Object.keys(zeroCounts()).every(
        (key) =>
          Number.isSafeInteger(
            value.counts![key as keyof CommandMetadata["counts"]],
          ) && value.counts![key as keyof CommandMetadata["counts"]] >= 0,
      )
    )
      return null;
    if (
      !value.files.every(
        (file) =>
          file &&
          typeof file.path === "string" &&
          typeof file.hash === "string" &&
          typeof file.module === "string" &&
          typeof file.version === "string" &&
          typeof file.cacheable === "boolean" &&
          ["clean", "partial", "failed"].includes(file.status),
      )
    )
      return null;
    if (
      !value.contexts.every(
        (file) =>
          file &&
          typeof file.path === "string" &&
          typeof file.hash === "string" &&
          ["clean", "failed"].includes(file.status),
      )
    )
      return null;
    if (
      !value.inventory.every(
        (file) =>
          file &&
          typeof file.path === "string" &&
          typeof file.hash === "string" &&
          (typeof file.module === "string" || file.module === null) &&
          typeof file.context === "boolean" &&
          (typeof file.reason === "string" || file.reason === null),
      )
    )
      return null;
    const state = value as CommandCheckpoint;
    if (
      (written ??
        fingerprint(
          state.projectId,
          state.configuration,
          state.settings,
          state.inventory,
          state,
        )) !== state.fingerprint
    )
      return null;
    return state;
  } catch {
    return null;
  }
}
/**
 * The fingerprint of `published` (a checked record this command decoded
 * itself; answers copy what they take from it, so no caller holds any
 * part of it) with the given configuration,
 * settings and inventory in place of its own, without hashing the tree:
 * its own fingerprint when they are equal to its own by content, else
 * undefined. Records are compared key by key, and only plain values count
 * as equal, so whatever would encode differently is never equal.
 */
export function publishedFingerprint(
  published: CommandCheckpoint,
  projectId: string | undefined,
  configuration: unknown,
  settings: unknown,
  inventory: readonly CapturedPath[],
): string | undefined {
  return projectId === published.projectId &&
    JSON.stringify(configuration) === JSON.stringify(published.configuration) &&
    JSON.stringify(settings) === JSON.stringify(published.settings) &&
    sameRecords(inventory, published.inventory)
    ? published.fingerprint
    : undefined;
}
function sameRecords(
  records: readonly object[],
  decoded: readonly object[],
): boolean {
  if (records.length !== decoded.length) return false;
  for (let index = 0; index < records.length; index++) {
    const record = records[index] as Record<string, unknown>;
    const other = decoded[index] as Record<string, unknown>;
    const keys = Object.keys(record);
    const otherKeys = Object.keys(other);
    if (keys.length !== otherKeys.length) return false;
    for (let at = 0; at < keys.length; at++) {
      const key = keys[at]!;
      const value = record[key];
      if (
        key !== otherKeys[at] ||
        value !== other[key] ||
        (value !== null &&
          typeof value !== "string" &&
          typeof value !== "boolean")
      )
        return false;
    }
  }
  return true;
}
/**
 * The record's fingerprint over these values (command-fingerprint.ts).
 * `base`, a checked record, lets rows equal to its own reuse their hashes.
 */
export function fingerprint(
  projectId: string | undefined,
  configuration: unknown,
  settings: unknown,
  inventory: CapturedPath[],
  metadata: CommandMetadata,
  base?: CommandCheckpoint | null,
): string {
  return recordFingerprint(
    JSON.stringify({
      schema: checkpointSchema,
      projectId,
      configuration,
      settings,
      counts: metadata.counts,
    }),
    { inventory, files: metadata.files, contexts: metadata.contexts },
    base ?? undefined,
  );
}
