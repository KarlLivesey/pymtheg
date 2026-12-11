// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import * as graphStore from "./store.js";
import type { SqliteGraphStore } from "./store.js";
import type { CapturedPath } from "./command-snapshot.js";
import type { ToolchainState } from "./command-toolchain.js";
export const checkpointSchema = "pymtheg.graph-complete/v1";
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
export function readMetadata(store: SqliteGraphStore | null): CommandMetadata {
  return {
    files: store ? graphStore.fileInventory(store) : [],
    contexts: store ? graphStore.contextInventory(store) : [],
    counts: store ? graphStore.counts(store) : zeroCounts(),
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
function checkedFrom(
  recorded: unknown,
  projectId: string | undefined,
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
      fingerprint(
        state.projectId,
        state.configuration,
        state.settings,
        state.inventory,
        state,
      ) !== state.fingerprint
    )
      return null;
    return state;
  } catch {
    return null;
  }
}
/**
 * The last fingerprint, by the identity of what it was made from. A sync
 * fingerprints the record it publishes, then checks that same record as
 * read back (`graphCommandState` keeps the published value) and against
 * the same inventory: one whole-tree hash, not three. Like the decoded
 * record, these values are never changed once a record is built from them.
 */
let lastFingerprint:
  | {
      inputs: readonly unknown[];
      value: string;
    }
  | undefined;
export function fingerprint(
  projectId: string | undefined,
  configuration: unknown,
  settings: unknown,
  inventory: CapturedPath[],
  metadata: CommandMetadata,
): string {
  const inputs = [
    projectId,
    configuration,
    settings,
    inventory,
    metadata.files,
    metadata.contexts,
    metadata.counts,
  ];
  if (
    lastFingerprint?.inputs.every((input, index) => input === inputs[index])
  )
    return lastFingerprint.value;
  const value = computeFingerprint(
    projectId,
    configuration,
    settings,
    inventory,
    metadata,
  );
  lastFingerprint = { inputs, value };
  return value;
}
function computeFingerprint(
  projectId: string | undefined,
  configuration: unknown,
  settings: unknown,
  inventory: CapturedPath[],
  metadata: CommandMetadata,
): string {
  const digest = createHash("sha256");
  digest.update(
    JSON.stringify({
      schema: checkpointSchema,
      projectId,
      configuration,
      settings,
      counts: metadata.counts,
    }),
  );
  for (const [kind, records] of [
    ["inventory", inventory],
    ["files", metadata.files],
    ["contexts", metadata.contexts],
  ] as const) {
    digest.update(kind);
    for (const record of records) digest.update(JSON.stringify(record) + "\n");
  }
  return digest.digest("hex");
}
