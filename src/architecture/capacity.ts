// SPDX-License-Identifier: MIT
/** Preview a checkpoint with the real writer and accounting triggers. The
 * source may be read-only or need migration. Only its private copy is ever
 * opened for writing. No preview creates a project or a writer identity. */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyDatabase, storagePath } from "../storage/local.js";
import { previewHistoryWriter } from "../storage/writer.js";
import { authorHere } from "./recorded-author.js";
import { historyPolicy, reclaimHistory } from "./history-space.js";
import { loadPreviewStore } from "./preview-store.js";
import { historyHeadroom, storedVersion } from "./store-accounting.js";
import { architectureLimits } from "./limits.js";
import { planItemForms } from "./plan-text.js";
import type { ArchitectureCapacity } from "./schema.js";
import { knownDocument } from "./stored-document.js";
import {
  closeArchitectureStore,
  nativeDocumentsOf,
  openArchitectureStore,
  storeActiveRevisionId,
  storeNativeRecords,
  storeRetainedBytes,
  storeStoredDocuments,
  type ArchitectureStore,
} from "./store.js";

/** The import allowance excludes only valid native plan pages (model.ts). */
function liveBytes(store: ArchitectureStore) {
  const head = storeActiveRevisionId(store);
  if (!head) return 0;
  const documents = storeStoredDocuments(store, head);
  if (!documents) throw Error("Cannot measure the active revision");
  const paths = nativeDocumentsOf(documents);
  const native = new Set(paths);
  const records = paths.length ? storeNativeRecords(store, head, paths) : null;
  let total = 0;
  for (const d of documents) {
    // Opening the copy and writing its checkpoint both refresh plan rows.
    // Only an unrecognised page needs to be read here.
    if (
      native.has(d.path) &&
      (records?.planFacts(d.path) ||
        planItemForms(d.text).exactNumbers !== null)
    )
      continue;
    total += knownDocument(d)?.bytes ?? Buffer.byteLength(d.text);
  }
  return total;
}

function budget(used: number, projected: number, limit: number) {
  return { used, limit, net: projected - used, remaining: limit - projected };
}

export async function previewCapacity(
  root: string,
  store: ArchitectureStore | null,
  signal: AbortSignal,
  save: (
    copy: ArchitectureStore,
    beforeRecords: () => void,
  ) => Promise<unknown>,
  revision?: string,
): Promise<ArchitectureCapacity> {
  signal.throwIfAborted();
  const policy = historyPolicy(root);
  const available = historyHeadroom(
    store?.snapshotSource?.path ?? store?.db.location() ?? root,
  );
  // The store requires a real directory, even when the system temporary
  // directory itself is reached through a symbolic link.
  const dir = await mkdtemp(join(await realpath(tmpdir()), "pym-capacity-"));
  try {
    // A legacy layout still needs the normal migration on an isolated copy.
    const currentLayout =
      store &&
      !store.snapshotSource &&
      storedVersion(store.db, store.storageVersion) >= 9;
    if (store && !currentLayout)
      await copyDatabase(store.db, storagePath(dir, "planning", true), signal);
    signal.throwIfAborted();
    const copy = await openArchitectureStore(dir, {
      writer:
        store?.recorded?.writer ??
        previewHistoryWriter(root, await authorHere(root)),
    });
    try {
      copy.projectRoot = root;
      copy.measureCapacity = true;
      const source = currentLayout
        ? await loadPreviewStore(copy, store, revision, signal)
        : null;
      const used = source?.used ?? storeRetainedBytes(copy);
      const current = liveBytes(copy);
      let checkpoint = used;
      let projected = used;
      let next = current;
      let reclaimedBytes = 0;
      // The quota hook runs after the receipt and lineage are recorded,
      // before COMMIT. Roll back even a successful preview. An unchanged
      // refresh skips the hook entirely, leaving both charges at zero.
      const measured = new Error("Checkpoint measured");
      copy.recorded = {
        ...copy.recorded!,
        quota() {
          projected = storeRetainedBytes(copy);
          if (policy.soft !== null && projected >= policy.soft)
            reclaimedBytes = reclaimHistory(
              copy.db,
              source ? "original" : "save",
              signal,
            );
          next = liveBytes(copy);
          throw measured;
        },
      };
      try {
        await save(copy, () => {
          checkpoint = storeRetainedBytes(copy);
        });
      } catch (error) {
        if (error !== measured) throw error;
      }
      signal.throwIfAborted();
      source?.checkSource();
      const live = budget(current, next, architectureLimits.snapshotBytes);
      const retained = budget(
        used,
        projected - reclaimedBytes,
        Math.min(policy.hard ?? Number.MAX_SAFE_INTEGER, used + available),
      );
      return {
        live,
        retained,
        softBytes: policy.soft,
        hardBytes: policy.hard,
        reclaimedBytes,
        diskAvailableBytes: available,
        checkpointBytes: checkpoint - used,
        recordBytes: projected - checkpoint,
        blockedBy:
          live.remaining < 0
            ? "live"
            : retained.remaining >= 0 || projected === used
              ? null
              : checkpoint - reclaimedBytes > retained.limit
                ? "checkpoint"
                : "records",
      };
    } finally {
      closeArchitectureStore(copy);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
