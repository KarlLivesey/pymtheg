// SPDX-License-Identifier: MIT
import {
  claimCommittedUnhooked,
  commandDataVersionUnhooked,
  transactionUnhooked,
  writeBatchUnhooked,
} from "./store-connection.js";
import {
  beginIndexRunUnhooked,
  completeGraphCommandStateUnhooked,
  completedAnalysisUnhooked,
  finishIndexRunUnhooked,
  invalidateGraphCommandStateUnhooked,
  verifyIndexCaptureUnhooked,
} from "./store-runs.js";
import {
  callLinksUnhooked,
  contextInventoryUnhooked,
  filesAtUnhooked,
  hasFileUnhooked,
  insertLinkUnhooked,
  removeFileUnhooked,
  replaceAnalysisUnhooked,
  replaceContextsUnhooked,
  replaceFileUnhooked,
} from "./store-today.js";

/**
 * The graph store's hook points: every call of these store operations,
 * from outside the store and from within it, goes through this record.
 * Tests replace an entry with a wrapper of the original to stop, kill or
 * count a run at that point; nothing else changes it.
 */
export const storeHooks = {
  transaction: transactionUnhooked,
  claimCommitted: claimCommittedUnhooked,
  commandDataVersion: commandDataVersionUnhooked,
  writeBatch: writeBatchUnhooked,
  beginIndexRun: beginIndexRunUnhooked,
  completedAnalysis: completedAnalysisUnhooked,
  verifyIndexCapture: verifyIndexCaptureUnhooked,
  finishIndexRun: finishIndexRunUnhooked,
  invalidateGraphCommandState: invalidateGraphCommandStateUnhooked,
  completeGraphCommandState: completeGraphCommandStateUnhooked,
  filesAt: filesAtUnhooked,
  replaceContexts: replaceContextsUnhooked,
  replaceFile: replaceFileUnhooked,
  insertLink: insertLinkUnhooked,
  removeFile: removeFileUnhooked,
  replaceAnalysis: replaceAnalysisUnhooked,
  contextInventory: contextInventoryUnhooked,
  hasFile: hasFileUnhooked,
  callLinks: callLinksUnhooked,
};

export const storeSettings = {
  /**
   * C-37: rows a batched write may add before it commits, counted as the
   * direct changes each write statement reports (the rows it inserts,
   * updates or deletes itself). Rows that triggers and cascades change are
   * not counted, so a batch holds more rows than its budget: on restic a
   * resolution batch cut at 50,000 direct changes held about 93,000 rows
   * as SQLite's total_changes() counts them. A cold cli/cli index on disk
   * took 224.5 s committing each file and 128.7 s in batches of 50,000
   * (with checkpoints every 100,000 pages); 20,000 was measured slower.
   * Tests lower it to put batch boundaries inside small fixtures.
   */
  writeBatchRows: 50_000,
};
