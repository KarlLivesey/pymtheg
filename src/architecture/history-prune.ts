// SPDX-License-Identifier: MIT
/** Explicit, reviewed removal of an old prefix of the active history.
 * Keep the ancestry of every branch intact from its fork onwards. Do not
 * invent a new parent for the first survivor. A later archive import can
 * restore its missing parent. Never discard audit receipts or identities. */
import { createHash } from "node:crypto";
import { beginImmediate } from "../storage/write-lock.js";
import { projectLimits, withHistoryStore } from "./history-maintenance.js";
import { namedRevisions, planningRecordsReader } from "./plan-entities.js";
import { hasPlanVersionTables } from "./plan-versions-table.js";
import { activeRevisionId } from "./store-records.js";
import {
  historyTables,
  retainedBytes,
  storedVersion,
} from "./store-accounting.js";
import { listedDocuments, listsNamedBy } from "./store-document-lists.js";
import { storageVersion } from "./store-open.js";
import type { ArchitectureStore } from "./store.js";

function stageAncestry(store: ArchitectureStore, active: string) {
  const { db } = store;
  // Use the recorded chain, never a clock or the order of an import.
  db.exec("CREATE TEMP TABLE ancestry(id TEXT PRIMARY KEY, depth INTEGER)");
  const { changes: revisions } = db
    .prepare(
      `WITH RECURSIVE chain(id,depth) AS (
    SELECT ?,0 UNION ALL
    SELECT p.parent, depth+1 FROM chain JOIN checkpoint_parents p ON p.checkpoint=chain.id
      WHERE p.parent IS NOT NULL AND depth < (SELECT count(*) FROM checkpoints)
  ) INSERT INTO ancestry SELECT * FROM chain`,
    )
    .run(active);
  return revisions;
}

function oldestProtection(store: ArchitectureStore, keep: number) {
  const { db } = store;
  db.exec(`CREATE TEMP TABLE protected(id TEXT, reason TEXT, PRIMARY KEY(id, reason)) WITHOUT ROWID;
    INSERT OR IGNORE INTO protected
      SELECT parent, 'branch point' FROM checkpoint_parents WHERE parent IS NOT NULL AND checkpoint NOT IN (SELECT id FROM ancestry)
      UNION ALL SELECT checkpoint, 'review' FROM checkpoint_reviews
      UNION ALL SELECT against, 'review' FROM checkpoint_reviews
      UNION ALL SELECT checkpoint, 'acknowledgement' FROM acknowledgement_records
      UNION ALL SELECT against, 'acknowledgement' FROM acknowledgement_records
      UNION ALL SELECT json_extract(json,'$.baseRevision'), 'recovery draft' FROM authoring_draft WHERE json IS NOT NULL;`);
  const pin = db.prepare(
    "INSERT OR IGNORE INTO protected VALUES(?, 'planning record')",
  );
  for (const item of planningRecordsReader(store).naming())
    for (const id of namedRevisions(item)) pin.run(id);
  if (hasPlanVersionTables(db))
    db.exec(
      "INSERT OR IGNORE INTO protected SELECT started_from, 'plan version' FROM plan_versions",
    );
  // A protected revision outside the requested window keeps the chain
  // from that revision to the active one. Report only the oldest such pin.
  const oldest = db
    .prepare(
      `SELECT id, depth FROM ancestry JOIN protected USING(id)
      WHERE depth >= ? ORDER BY depth DESC LIMIT 1`,
    )
    .get(keep);
  if (!oldest) return null;
  const id = String(oldest.id);
  return {
    id,
    label: String(
      db.prepare("SELECT label FROM checkpoints WHERE id=?").get(id)?.label ??
        "",
    ),
    kept: Number(oldest.depth) + 1,
    reasons: db
      .prepare("SELECT reason FROM protected WHERE id=? ORDER BY reason")
      .all(id)
      .map((row) => String(row.reason)),
  };
}

// The oldest survivor's parent is the newest removal on this branch.
// Read their labels before narrowing ancestry to the removal selection.
function pruneBoundary({ db }: ArchitectureStore, kept: number) {
  const row = db
    .prepare(
      `SELECT k.id AS kept, k.label AS keptLabel, r.id AS removed, r.label AS removedLabel
       FROM ancestry a JOIN checkpoints k ON k.id=a.id
       JOIN checkpoint_parents p ON p.checkpoint=k.id
       JOIN checkpoints r ON r.id=p.parent WHERE a.depth=?`,
    )
    .get(kept - 1);
  if (!row)
    throw Error("Cannot identify the revisions at the pruning boundary.");
  return {
    newestRemoved: { id: String(row.removed), label: String(row.removedLabel) },
    oldestKept: { id: String(row.kept), label: String(row.keptLabel) },
  };
}

function candidates(store: ArchitectureStore, active: string, keep: number) {
  const length = stageAncestry(store, active);
  const protection = length > keep ? oldestProtection(store, keep) : null;
  const kept = protection?.kept ?? keep;
  const boundary = length > kept ? pruneBoundary(store, kept) : null;
  store.db.prepare("DELETE FROM ancestry WHERE depth < ?").run(kept);
  return { protection, boundary };
}

// Only a non-empty, validated selection needs to inspect shared content.
function stageRemovableContent({ db }: ArchitectureStore) {
  db.exec(`CREATE TEMP TABLE doomed_snapshots(id TEXT PRIMARY KEY);
    INSERT INTO doomed_snapshots
      SELECT snapshot FROM checkpoints WHERE id IN (SELECT id FROM ancestry)
      EXCEPT SELECT snapshot FROM checkpoints WHERE id NOT IN (SELECT id FROM ancestry);
    CREATE TEMP TABLE doomed_blobs(hash TEXT PRIMARY KEY);
    INSERT INTO doomed_blobs
      SELECT hash FROM documents WHERE revision IN (SELECT id FROM doomed_snapshots)
      EXCEPT SELECT hash FROM documents WHERE revision NOT IN (SELECT id FROM doomed_snapshots);
    CREATE TEMP TABLE doomed_chunks(hash TEXT PRIMARY KEY);
    INSERT INTO doomed_chunks
      SELECT j.value FROM blobs b, json_each(b.parts) j WHERE b.hash IN (SELECT hash FROM doomed_blobs)
      EXCEPT SELECT j.value FROM blobs b, json_each(b.parts) j WHERE b.hash NOT IN (SELECT hash FROM doomed_blobs);`);
}

// Preview the same rows that apply deletes, in foreign key order. The
// first survivor also loses its parent link into the removed prefix.
const removedRows = {
  plan_record_history: "checkpoint IN (SELECT id FROM ancestry)",
  checkpoint_parents:
    "parent IN (SELECT id FROM ancestry) OR checkpoint IN (SELECT id FROM ancestry)",
  checkpoint_log: "checkpoint IN (SELECT id FROM ancestry)",
  checkpoints: "id IN (SELECT id FROM ancestry)",
  // A full list stays while any remaining snapshot shares it.
  document_list_rows: `list NOT IN (${listsNamedBy("revision NOT IN (SELECT id FROM doomed_snapshots)")})`,
  document_lists: "revision IN (SELECT id FROM doomed_snapshots)",
  revisions: "id IN (SELECT id FROM doomed_snapshots)",
  blobs: "hash IN (SELECT hash FROM doomed_blobs)",
  blob_chunks: "hash IN (SELECT hash FROM doomed_chunks)",
};

function pruneSelection(
  store: ArchitectureStore,
  version: number,
  apply: boolean,
  signal: AbortSignal,
  progress?: (message: string) => void,
) {
  const { db } = store;
  progress?.("Checking shared content…");
  stageRemovableContent(store);
  progress?.("Measuring retained bytes…");
  const costs = new Map(historyTables(db, version).tables);
  const before = apply ? retainedBytes(db, version) : 0;
  let contentBytes = 0;
  // Opening a writer upgrades older stores and changes which rows count.
  const previewTotal = !apply && version === storageVersion;
  let total = 0;
  for (const [table, where] of Object.entries(removedRows)) {
    signal.throwIfAborted();
    const cost = costs.get(table);
    // A preview of an older layout has no history rows or lists to count.
    if (
      !cost &&
      (table === "plan_record_history" ||
        (table.startsWith("document_list") && !listedDocuments(version)))
    )
      continue;
    const content = table === "blobs" || table === "blob_chunks";
    if (content || previewTotal) {
      if (!cost) throw Error(`Cannot measure history in ${table}.`);
      const row = db
        .prepare(
          `SELECT coalesce(sum(${cost(table)}),0) AS n FROM ${table} WHERE ${where}`,
        )
        .get()!;
      if (content) contentBytes += Number(row.n);
      total += Number(row.n);
    }
    if (apply) db.exec(`DELETE FROM ${table} WHERE ${where}`);
  }
  if (apply && db.prepare("PRAGMA foreign_key_check").get())
    throw Error("History links could not be preserved.");
  const reclaimedBytes = apply ? before - retainedBytes(db, version) : 0;
  return {
    contentBytes,
    reclaimableBytes: apply ? reclaimedBytes : previewTotal ? total : null,
    reclaimedBytes,
  };
}

// The CLI binds confirmation to the ordered selection. Studio and MCP
// need only its size, so leave the rows in SQLite for those estimates.
const selectedCheckpoints = "FROM ancestry a JOIN checkpoints c ON c.id=a.id";

function reviewSelection(
  store: ArchitectureStore,
  active: string,
  keep: number,
) {
  const { db } = store;
  // A closed WAL backup is previewed through a fresh temporary copy.
  // Bind the token to the database that apply will open.
  const file = store.snapshotSource?.path ?? db.location();
  const digest = createHash("sha256").update(
    JSON.stringify([file, active, keep]),
  );
  let revisions = 0;
  for (const row of db
    .prepare(
      `SELECT a.id,c.snapshot ${selectedCheckpoints} ORDER BY depth DESC`,
    )
    .iterate()) {
    digest.update(JSON.stringify([row.id, row.snapshot]));
    revisions++;
  }
  return { revisions, token: digest.digest("hex") };
}

type Request =
  | { mode: "estimate"; progress: (message: string) => void }
  | { mode: "review"; apply: string | undefined };

function prune(
  root: string,
  store: ArchitectureStore,
  keep: number,
  request: Request,
  signal: AbortSignal,
) {
  const apply = request.mode === "review" ? request.apply : undefined;
  const progress = request.mode === "estimate" ? request.progress : undefined;
  const { db } = store;
  const version = storedVersion(db, 0);
  if (version < 9)
    throw Error(
      "Open this older design for writing before reviewing its history.",
    );
  if (apply) beginImmediate(db);
  else db.exec("BEGIN");
  try {
    const active = activeRevisionId(db);
    if (!active) throw Error("No active design revision.");
    progress?.("Checking protected revisions…");
    const { protection, boundary } = candidates(store, active, keep);
    const review =
      request.mode === "review" ? reviewSelection(store, active, keep) : null;
    const token = review?.token;
    const revisions =
      review?.revisions ??
      Number(
        db.prepare(`SELECT count(*) AS n ${selectedCheckpoints}`).get()!.n,
      );
    if (apply && token !== apply)
      throw Error(
        "History changed or the preview token is wrong. Preview pruning again.",
      );
    signal.throwIfAborted();
    const savings = revisions
      ? pruneSelection(store, version, !!apply, signal, progress)
      : { contentBytes: 0, reclaimableBytes: 0, reclaimedBytes: 0 };
    const projection = apply
      ? null
      : projectLimits(root, db, version, savings.reclaimableBytes);
    signal.throwIfAborted();
    db.exec(apply ? "COMMIT" : "ROLLBACK");
    return {
      active,
      keep,
      protection,
      boundary,
      revisions,
      ...savings,
      projection,
      token,
      applied: !!apply,
    };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function checkKeep(keep: number) {
  if (!Number.isSafeInteger(keep) || keep < 1)
    throw Error("Choose a positive number of recent revisions to keep.");
}

export async function estimatePruning(
  root: string,
  keep: number,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  checkKeep(keep);
  return withHistoryStore(root, false, signal, (store) => {
    const { revisions, protection, boundary, reclaimableBytes, projection } =
      prune(root, store, keep, { mode: "estimate", progress }, signal);
    return {
      keep,
      revisions,
      protection,
      boundary,
      reclaimableBytes,
      projection,
    };
  });
}

export async function pruneHistory(
  root: string,
  keep: number,
  apply: string | undefined,
  signal: AbortSignal,
) {
  checkKeep(keep);
  return withHistoryStore(root, !!apply, signal, (store) =>
    prune(root, store, keep, { mode: "review", apply }, signal),
  );
}
