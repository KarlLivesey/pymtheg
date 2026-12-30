// SPDX-License-Identifier: MIT
/** A checkpoint preview needs the active design and the identities that a
 * save compares against. Older texts, snapshots and receipts stay on disk
 * in the original store. Fetch historical matches by key before measuring. */
import { pathToFileURL } from "node:url";
import type { DatabaseSync as Database } from "node:sqlite";
import { digestFormMark } from "../storage/recorded-history.js";
import { ensurePlanVersionTables } from "./plan-versions-table.js";
import { retainedBytes, storedVersion } from "./store-accounting.js";
import {
  copyDocumentLists,
  listedDocuments,
  listsNamedBy,
} from "./store-document-lists.js";
import { blobLayout, chunkManifest } from "./store-blobs.js";
import { storageVersion } from "./store-open.js";
import { fileIdentity } from "../shared/file-identity.js";
import { refreshStorePlanRowsLocked, type ArchitectureStore } from "./store.js";

/** Bring over the lists of the snapshots loaded, as they are stored. */
function loadLists(db: Database) {
  const where = "revision IN (SELECT id FROM main.revisions)";
  db.exec(`
    INSERT OR IGNORE INTO main.document_lists SELECT * FROM original.document_lists WHERE ${where};
    INSERT OR IGNORE INTO main.document_list_rows SELECT * FROM original.document_list_rows
      WHERE list IN (${listsNamedBy(where, "original")});
  `);
}

/** Pull in only the texts this checkpoint references, once each. */
function loadTexts(db: Database) {
  db.exec(`
    INSERT OR IGNORE INTO main.blobs
      SELECT * FROM original.blobs WHERE hash IN
        (SELECT hash FROM main.documents WHERE revision IN (SELECT id FROM main.revisions));
    INSERT OR IGNORE INTO main.blob_chunks SELECT * FROM original.blob_chunks
      WHERE hash IN (SELECT j.value FROM main.blobs b, json_each(b.parts) j);
  `);
}

export async function loadPreviewStore(
  copy: ArchitectureStore,
  source: ArchitectureStore,
  revision: string | undefined,
  signal: AbortSignal,
) {
  const { db } = copy;
  const file = source.db.location()!;
  // A connection that created the file had no identity before opening it.
  const identity = source.opened ?? fileIdentity(file);
  db.prepare("ATTACH DATABASE ? AS original").run(
    pathToFileURL(file).href + "?mode=ro",
  );
  const version = () =>
    db.prepare("PRAGMA original.data_version").get()!.data_version;
  const start = version();
  function checkSource() {
    if (!identity || version() !== start || identity !== fileIdentity(file))
      throw Error(
        "The design changed during preview. Preview the files again.",
      );
  }
  checkSource();
  // A version 9 store gains document and plan-history accounting on
  // its next write. Measure the same rows without migrating the source.
  let used = retainedBytes(source.db, storageVersion);
  const listed = listedDocuments(storedVersion(source.db, 0));
  db.exec("BEGIN");
  try {
    // Tombstones identify reintroduced records. Their previous IDs may
    // already be in the lineage table. A receipt needs only the last
    // sequence number, not any earlier change body.
    db.exec(`
      INSERT INTO main.shared_record_ids SELECT * FROM original.shared_record_ids
        WHERE kind IN ('document','entity','link');
      INSERT INTO main.shared_record_lineage SELECT * FROM original.shared_record_lineage
        WHERE id IN (SELECT id FROM main.shared_record_ids WHERE hash IS NULL);
      INSERT INTO main.recorded_changes(id,sequence,body)
        SELECT id,sequence,'' FROM original.recorded_changes ORDER BY sequence DESC LIMIT 1;
      INSERT INTO main.code_links SELECT * FROM original.code_links WHERE removed=0;
    `);
    db.prepare(
      "INSERT OR REPLACE INTO main.meta SELECT * FROM original.meta WHERE key IN ('active','index_records',?)",
    ).run(digestFormMark);
    // A put based on an older revision also checks that revision's hashes.
    db.prepare(
      `INSERT INTO main.revisions SELECT * FROM original.revisions WHERE id IN
      (SELECT snapshot FROM original.checkpoints WHERE id IN ((SELECT value FROM main.meta WHERE key='active'),?))`,
    ).run(revision ?? null);
    db.prepare(
      `INSERT INTO main.checkpoints SELECT * FROM original.checkpoints
      WHERE id IN ((SELECT value FROM main.meta WHERE key='active'),?)`,
    ).run(revision ?? null);
    if (listed) loadLists(db);
    else {
      const before = retainedBytes(db, storageVersion);
      copyDocumentLists(db, "original", "documents");
      used += retainedBytes(db, storageVersion) - before;
    }
    loadTexts(db);
    if (
      db
        .prepare(
          "SELECT 1 FROM original.sqlite_master WHERE name='plan_version_entries'",
        )
        .get()
    ) {
      ensurePlanVersionTables(db);
      db.exec(`
        INSERT INTO main.plan_versions SELECT * FROM original.plan_versions WHERE status='open';
        INSERT INTO main.plan_version_entries SELECT * FROM original.plan_version_entries
          WHERE version IN (SELECT id FROM main.plan_versions);
      `);
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  await refreshStorePlanRowsLocked(copy, signal);
  copy.prepareMeasurement = (snapshot, documents, hashes) => {
    checkSource();
    // Reverting a document or a snapshot reuses its original representation,
    // even if it was stored before chunking was introduced.
    db.prepare(
      "INSERT OR IGNORE INTO main.revisions SELECT * FROM original.revisions WHERE id=?",
    ).run(snapshot);
    if (listed) loadLists(db);
    // The active and base revisions already have all their texts. For
    // each other document, reuse its stored chunk list if it has one.
    const present = db.prepare("SELECT 1 FROM main.blobs WHERE hash=?");
    const old = db.prepare(
      "INSERT INTO main.blobs SELECT * FROM original.blobs WHERE hash=? RETURNING parts",
    );
    const loadParts = db.prepare(`
      INSERT INTO main.blob_chunks SELECT * FROM original.blob_chunks
      WHERE hash IN (SELECT j.value FROM json_each(?) j
        WHERE NOT EXISTS (SELECT 1 FROM main.blob_chunks WHERE hash=j.value))`);
    for (const document of documents) {
      const key = hashes.get(document.path)!;
      if (present.get(key)) continue;
      const stored = old.get(key);
      if (stored) {
        if (stored.parts != null) loadParts.run(stored.parts);
      } else {
        const chunks = blobLayout(storageVersion, document.text);
        if (chunks) loadParts.run(chunkManifest(chunks));
      }
    }
    // The triggers have counted all the rows brought over. Start the
    // transaction's delta at the real store's retained total instead.
    db.prepare("UPDATE main.retained_total SET bytes=? WHERE id=1").run(used);
  };
  return { used, checkSource };
}
