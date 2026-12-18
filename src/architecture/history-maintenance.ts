// SPDX-License-Identifier: MIT
import { beginImmediate, withWriteLock } from "../storage/write-lock.js";
import { planningExists } from "./code-links-store.js";
import { withDesignLock } from "./design-lock.js";
import { historyPolicy, reclaimHistory } from "./history-space.js";
import { retainedBytes, storedVersion } from "./store-accounting.js";
import { storageVersion } from "./store-open.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  type ArchitectureStore,
} from "./store.js";

/** Work on the local history without loading the shared design folder.
 * Only an explicit apply takes the design lock and opens a writer. */
export async function withHistoryStore<T>(
  root: string,
  apply: boolean,
  signal: AbortSignal,
  work: (store: ArchitectureStore) => T,
) {
  signal.throwIfAborted();
  if (!(await planningExists(root))) throw Error("No stored design history.");
  const run = async () => {
    const store = await openArchitectureStore(root, { readOnly: !apply });
    try {
      return apply
        ? await withWriteLock(store.db, () => work(store), signal)
        : work(store);
    } finally {
      closeArchitectureStore(store);
    }
  };
  return apply ? withDesignLock(root, run, signal) : run();
}

// Compare savings with the retained total from this same read transaction.
// A pending upgrade can change which rows count, so do not project across it.
export function projectLimits(
  root: string,
  db: ArchitectureStore["db"],
  version: number,
  reclaimedBytes: number | null,
) {
  if (version < storageVersion || reclaimedBytes === null) return null;
  const policy = historyPolicy(root);
  if (policy.soft === null) return null;
  return {
    retainedBytes: retainedBytes(db, version) - reclaimedBytes,
    softBytes: policy.soft,
    hardBytes: policy.hard,
  };
}

export function compactHistory(
  root: string,
  apply: boolean,
  signal: AbortSignal,
  onPiece?: () => void,
) {
  return withHistoryStore(root, apply, signal, ({ db }) => {
    if (apply) beginImmediate(db);
    else db.exec("BEGIN");
    try {
      const version = storedVersion(db, 0);
      if (version < 9)
        throw Error(
          "Back up this older design and open it for writing before previewing compression.",
        );
      const before = apply ? retainedBytes(db, version) : 0;
      const reclaimedBytes = reclaimHistory(
        db,
        apply ? "compact" : "preview",
        signal,
        onPiece,
      );
      if (apply && before - retainedBytes(db, version) !== reclaimedBytes)
        throw Error(
          "History compression did not match the retained byte count.",
        );
      const projection = apply
        ? null
        : projectLimits(root, db, version, reclaimedBytes);
      signal.throwIfAborted();
      db.exec(apply ? "COMMIT" : "ROLLBACK");
      return {
        applied: apply,
        projection,
        reclaimedBytes,
        upgradePending: version < storageVersion,
      };
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  });
}
