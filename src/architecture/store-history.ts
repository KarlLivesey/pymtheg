// SPDX-License-Identifier: MIT
/** Portable history archives: export, and the merge of a validated archive. */
import type { DatabaseSync as Database } from "node:sqlite";
import { compareText } from "../shared/order.js";
import {
  acknowledgementSchema,
  mergeAcknowledgement,
} from "./acknowledgements.js";
import {
  documentSetHash,
  validateHistory,
  validateParentGraph,
  type historySchema,
} from "./history.js";
import { ArchitectureConflict } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import { checkpointStorageBytes, retainedBytes } from "./store-accounting.js";
import { readDraft } from "./store-records.js";
import {
  legacyAcknowledgement,
  listRevisions,
  syncAcknowledgements,
} from "./store-reviews.js";

export function exportHistory(db: Database, version: number) {
  const snapshots = db
    .prepare("SELECT id,index_json FROM revisions ORDER BY id")
    .all()
    .map((row) => {
      const documents = db
        .prepare("SELECT path,hash FROM documents WHERE revision=?")
        .all(String(row.id))
        .map((d) => ({ path: String(d.path), hash: String(d.hash) }))
        .sort((a, b) => compareText(a.path, b.path));
      const contentHash = documentSetHash(documents);
      const recorded: unknown = JSON.parse(String(row.index_json));
      if (
        recorded &&
        typeof recorded === "object" &&
        "contentHash" in recorded &&
        recorded.contentHash !== contentHash
      )
        throw Error("Stored architecture document identity mismatch");
      return { id: row.id, contentHash, documents };
    });
  const revisions = listRevisions(db, version).map(
    ({ snapshotHash, ...row }) => ({
      ...row,
      snapshot: snapshotHash,
    }),
  );
  const blobs = db
    .prepare(
      version === 1
        ? "SELECT hash,text FROM documents GROUP BY hash"
        : "SELECT hash,text FROM blobs ORDER BY hash",
    )
    .all();
  const active = db
    .prepare("SELECT value FROM meta WHERE key='active'")
    .get()?.value;
  return validateHistory({
    schema: "pymtheg.architecture-history/v3",
    active,
    snapshots,
    revisions,
    blobs,
    draft: readDraft(db).draft,
  });
}

/** Commits an archive whose content was already validated, in one transaction. */
export function commitValidatedHistory(
  db: Database,
  version: number,
  archive: import("zod").infer<typeof historySchema>,
  expectedActive?: string | null,
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db
      .prepare("SELECT value FROM meta WHERE key='active'")
      .get()?.value;
    if (expectedActive !== undefined && (current ?? null) !== expectedActive)
      throw new ArchitectureConflict(
        "The current architecture changed. Preview the history archive again.",
      );
    const draft = readDraft(db).draft;
    if (
      draft &&
      archive.draft &&
      JSON.stringify(draft) !== JSON.stringify(archive.draft)
    )
      throw new ArchitectureConflict(
        "This workspace already has a different recovery draft. Finish or export it before importing history; neither draft was changed.",
      );
    const knownCheckpoint = db.prepare(
      "SELECT snapshot,label,created,source FROM checkpoints WHERE id=?",
    );
    const knownParent = db.prepare(
      "SELECT parent FROM checkpoint_parents WHERE checkpoint=?",
    );
    const reviewRows = new Set(
      db
        .prepare("SELECT checkpoint,against FROM checkpoint_reviews")
        .all()
        .map((row) => String(row.checkpoint) + ":" + String(row.against)),
    );
    let reviewBytes = 0;
    for (const checkpoint of archive.revisions)
      for (const against of checkpoint.reviewedAgainst ?? []) {
        const key = checkpoint.id + ":" + against;
        if (!reviewRows.has(key)) {
          reviewRows.add(key);
          reviewBytes += Buffer.byteLength(checkpoint.id + against);
        }
      }
    if (reviewRows.size > 10000)
      throw Error("Branch review limit (10000) exceeded");
    let lineageBytes = reviewBytes;
    let novelCheckpoints = 0;
    for (const checkpoint of archive.revisions) {
      const old = knownCheckpoint.get(checkpoint.id);
      if (
        old &&
        (old.snapshot !== checkpoint.snapshot ||
          old.label !== checkpoint.label ||
          old.created !== checkpoint.created ||
          old.source !== checkpoint.source)
      )
        throw new ArchitectureConflict(
          "A matching checkpoint has different metadata or content. Import into an empty workspace to preserve both histories.",
        );
      const lineage = knownParent.get(checkpoint.id);
      if (
        lineage &&
        checkpoint.parentId !== undefined &&
        lineage.parent !== checkpoint.parentId
      )
        throw new ArchitectureConflict(
          "A matching checkpoint has different parent history. Neither history was changed.",
        );
      if (!lineage && checkpoint.parentId !== undefined)
        lineageBytes += Buffer.byteLength(
          checkpoint.id + (checkpoint.parentId ?? ""),
        );
      if (!old) novelCheckpoints++;
    }
    const combinedParents = new Map<string, string | null | undefined>(
      db
        .prepare(
          "SELECT c.id,p.checkpoint,p.parent FROM checkpoints c LEFT JOIN checkpoint_parents p ON p.checkpoint=c.id",
        )
        .all()
        .map((row) => [
          String(row.id),
          row.checkpoint
            ? row.parent === null
              ? null
              : String(row.parent)
            : undefined,
        ]),
    );
    for (const checkpoint of archive.revisions) {
      if (
        !combinedParents.has(checkpoint.id) ||
        checkpoint.parentId !== undefined
      )
        combinedParents.set(checkpoint.id, checkpoint.parentId);
    }
    validateParentGraph(combinedParents);
    if (
      Number(
        db.prepare("SELECT count(*) AS n FROM checkpoints").get()?.n ?? 0,
      ) +
        novelCheckpoints >
      architectureLimits.maxRevisions
    )
      throw Error(
        "History import exceeds 10,000 checkpoints; existing history was preserved.",
      );
    const known = new Set(
      db
        .prepare("SELECT hash FROM blobs")
        .all()
        .map((row) => String(row.hash)),
    );
    const knownSnapshots = new Set(
      db
        .prepare("SELECT id FROM revisions")
        .all()
        .map((row) => String(row.id)),
    );
    for (const snapshot of archive.snapshots)
      if (knownSnapshots.has(snapshot.id)) {
        const stored = db
          .prepare("SELECT path,hash FROM documents WHERE revision=?")
          .all(snapshot.id)
          .map((d) => ({ path: String(d.path), hash: String(d.hash) }));
        if (documentSetHash(stored) !== snapshot.contentHash)
          throw new ArchitectureConflict(
            "A matching snapshot has different document content. Neither history was changed.",
          );
      }
    const additional =
      archive.blobs
        .filter((blob) => !known.has(blob.hash))
        .reduce((n, blob) => n + Buffer.byteLength(blob.text), 0) +
      archive.snapshots
        .filter((snapshot) => !knownSnapshots.has(snapshot.id))
        .reduce(
          (n, snapshot) =>
            n +
            Buffer.byteLength(
              JSON.stringify({
                indexVersion: 0,
                id: snapshot.id,
                contentHash: snapshot.contentHash,
              }),
            ),
          0,
        ) +
      archive.revisions
        .filter((checkpoint) => !knownCheckpoint.get(checkpoint.id))
        .reduce(
          (n, checkpoint) =>
            n +
            checkpointStorageBytes(
              checkpoint.label,
              checkpoint.source,
              checkpoint.created,
              checkpoint.id,
              checkpoint.snapshot,
            ),
          0,
        );
    if (
      retainedBytes(db, version) + additional + lineageBytes >
      architectureLimits.retainedBytes
    )
      throw Error(
        "History import exceeds the retained-content quota; existing history was preserved.",
      );
    const putBlob = db.prepare("INSERT OR IGNORE INTO blobs VALUES(?,?)"),
      putSnapshot = db.prepare(
        "INSERT OR IGNORE INTO revisions VALUES(?,?,?,?,?)",
      ),
      putDocument = db.prepare("INSERT OR IGNORE INTO documents VALUES(?,?,?)"),
      putCheckpoint = db.prepare(
        "INSERT OR IGNORE INTO checkpoints VALUES(?,?,?,?,?)",
      );
    for (const blob of archive.blobs) putBlob.run(blob.hash, blob.text);
    for (const snapshot of archive.snapshots) {
      putSnapshot.run(
        snapshot.id,
        "",
        "",
        "",
        JSON.stringify({
          indexVersion: 0,
          id: snapshot.id,
          contentHash: snapshot.contentHash,
        }),
      );
      for (const document of snapshot.documents)
        putDocument.run(snapshot.id, document.path, document.hash);
    }
    // Portable archives list newest first; append oldest first to preserve that order.
    for (const checkpoint of [...archive.revisions].reverse()) {
      const inserted = putCheckpoint.run(
        checkpoint.id,
        checkpoint.snapshot,
        checkpoint.label,
        checkpoint.created,
        checkpoint.source,
      );
      if (Number(inserted.changes))
        db.prepare("INSERT INTO checkpoint_log(checkpoint) VALUES(?)").run(
          checkpoint.id,
        );
    }
    for (const checkpoint of archive.revisions)
      if (checkpoint.parentId !== undefined)
        db.prepare("INSERT OR IGNORE INTO checkpoint_parents VALUES(?,?)").run(
          checkpoint.id,
          checkpoint.parentId,
        );
    for (const checkpoint of archive.revisions) {
      const records =
        checkpoint.reviewRecords ??
        (checkpoint.reviewedAgainst ?? []).map((against) =>
          legacyAcknowledgement(checkpoint.id, against),
        );
      for (const record of records) {
        const existing = db
          .prepare(
            "SELECT checkpoint,record FROM acknowledgement_records WHERE id=?",
          )
          .get(record.id);
        if (existing && existing.checkpoint !== checkpoint.id)
          throw Error("Conflicting branch acknowledgement checkpoint");
        const merged = existing
          ? mergeAcknowledgement(
              acknowledgementSchema.parse(JSON.parse(String(existing.record))),
              record,
            )
          : mergeAcknowledgement(record, record);
        db.prepare(
          "INSERT INTO acknowledgement_records VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record",
        ).run(merged.id, checkpoint.id, merged.against, JSON.stringify(merged));
      }
    }
    if (
      Number(
        db.prepare("SELECT count(*) AS n FROM acknowledgement_records").get()
          ?.n,
      ) > 10000
    )
      throw Error("Branch review record limit (10000) exceeded");
    syncAcknowledgements(db);
    if (retainedBytes(db, version) > architectureLimits.retainedBytes)
      throw Error("Retained-content quota exceeded");
    if (!current)
      db.prepare("INSERT INTO meta VALUES('active',?)").run(archive.active);
    if (!draft && archive.draft)
      db.prepare(
        "INSERT INTO authoring_draft VALUES('active',1,?) ON CONFLICT(key) DO UPDATE SET version=version+1,json=excluded.json",
      ).run(JSON.stringify(archive.draft));
    db.exec("COMMIT");
    return {
      importedRevisions: archive.revisions.length,
      active: current ?? archive.active,
      keptCurrent: !!current,
      recoveryDraftRetained: !!archive.draft,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
