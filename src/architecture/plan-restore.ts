// SPDX-License-Identifier: MIT
/** Restoring an earlier checkpoint, and listing the checkpoints to choose
 * from, for the CLI (`plan restore`, `plan checkpoints`) and MCP
 * (`plan_versions` restore, checkpoints). Studio restores by the same
 * `restoreArchitectureRevision`, so the three surfaces share one rule. */
import { architectureHead, withArchitectureAccess } from "./access.js";
import { restoreArchitectureRevision } from "./edits.js";
import { lockError, projectRoot, withStore } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { ArchitectureConflict } from "./import-merge.js";
import { PlanVersionError } from "./plan-versions.js";
import { readPlanAt, type RecordWriteInput } from "./plan-versions-store.js";
import { storeActiveRevisionId, storeRevisionPage } from "./store.js";

export type RestoreCheckpointInput = CodeLinkOptions &
  RecordWriteInput & { checkpoint: string };

export interface RestoreCheckpointResult {
  /** The checkpoint whose documents are now current. */
  restored: string;
  /** The new checkpoint saved by the restore; the current one when the
   * documents were already the same (nothing was saved). */
  checkpoint: string;
  unchanged: boolean;
}

export async function restoreCheckpoint(
  input: RestoreCheckpointInput,
): Promise<RestoreCheckpointResult> {
  const root = await projectRoot(input.root);
  try {
    return await withArchitectureAccess(root, input.access, async (access) => {
      const before = await architectureHead(access);
      const saved = await restoreArchitectureRevision(
        access,
        input.checkpoint.trim(),
        input.signal ?? new AbortController().signal,
        input.source,
      );
      return {
        restored: input.checkpoint.trim(),
        checkpoint: saved.id,
        unchanged: saved.id === before,
      };
    });
  } catch (error) {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    const status = (error as { status?: number }).status;
    if (error instanceof ArchitectureConflict || status === 400)
      throw new PlanVersionError("invalid-input", (error as Error).message);
    if (status === 404)
      throw new PlanVersionError("item-not-found", (error as Error).message);
    throw error;
  }
}

/** One page of saved checkpoints, newest first, and which one is current. */
export async function checkpointPage(
  input: CodeLinkOptions,
  offset: number,
  limit: number,
) {
  const root = await projectRoot(input.root);
  return withStore(
    root,
    false,
    input.writer,
    (store) => {
      if (!store) return { current: null, items: [], total: 0 };
      // The page, its count and the current checkpoint in one read
      // transaction: a save between them is in all or none.
      return readPlanAt(store, () => {
        const page = storeRevisionPage(store, offset, limit);
        return {
          current: storeActiveRevisionId(store),
          items: page.items.map((r) => ({
            id: r.id,
            label: r.label,
            created: r.created,
            source: r.source,
          })),
          total: page.total,
        };
      });
    },
    false,
    input.designLoaded,
  );
}
