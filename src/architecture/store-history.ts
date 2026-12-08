// SPDX-License-Identifier: MIT
/** Portable history archives: export, and the merge of a validated archive. */
import { beginImmediate } from "../storage/write-lock.js";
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
import { ArchitectureConflict, sourceRegistryPath } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import { checkpointStorageBytes, retainedBytes } from "./store-accounting.js";
import { blobCost, blobText, eachBlob, putBlob } from "./store-blobs.js";
import { sharedSnapshot } from "./design-local.js";
import { headingRegistryPath } from "./headings.js";
import { exportedDraft, readDraft } from "./store-records.js";
import {
  legacyAcknowledgement,
  syncAcknowledgements,
} from "./store-reviews.js";
import { listRevisions } from "./store-revisions.js";
import { exportDesignData, mergeDesignData } from "./store-design.js";

/** The label an exported checkpoint that changed only a private source's
 * part carries in place of its own. */
export const privateChangeLabel = "A change to a private design source";
const privateChangeSource = "private";
const registryPaths = new Set([sourceRegistryPath, headingRegistryPath]);

/** A stored document text by its hash. */
const storedText = (db: Database, version: number) => (key: string) =>
  version === 1
    ? (db.prepare("SELECT text FROM documents WHERE hash=? LIMIT 1").get(key)
        ?.text as string | undefined)
    : (blobText(db, version, key) ?? undefined);

/**
 * The portable history archive. Documents a private source holds (a private design
 * source, design-local.ts) are left out of every snapshot, with
 * their import inventories and registry entries, unless `includePrivate`;
 * `omittedPrivate` counts the distinct paths left out.
 */
export function exportHistory(
  db: Database,
  version: number,
  options: { includePrivate?: boolean } = {},
) {
  const text = storedText(db, version);
  const local = new Set<string>();
  const sharedTexts = new Map<string, string>();
  // Snapshots holding a private source's documents, and those whose shared
  // part is the registries alone.
  const holdsLocal = new Set<string>(),
    registriesOnly = new Set<string>();
  const snapshots = db
    .prepare("SELECT id,index_json FROM revisions ORDER BY id")
    .all()
    .map((row) => {
      const stored = db
        .prepare("SELECT path,hash FROM documents WHERE revision=?")
        .all(String(row.id))
        .map((d) => ({ path: String(d.path), hash: String(d.hash) }))
        .sort((a, b) => compareText(a.path, b.path));
      const recorded: unknown = JSON.parse(String(row.index_json));
      if (
        recorded &&
        typeof recorded === "object" &&
        "contentHash" in recorded &&
        recorded.contentHash !== documentSetHash(stored)
      )
        throw Error("Stored architecture document identity mismatch");
      let documents = stored;
      if (!options.includePrivate) {
        const shared = sharedSnapshot(stored, text);
        documents = shared.documents;
        for (const path of shared.local) local.add(path);
        for (const t of shared.texts) sharedTexts.set(t.hash, t.text);
        if (shared.local.size) holdsLocal.add(String(row.id));
        if (documents.every((d) => registryPaths.has(d.path)))
          registriesOnly.add(String(row.id));
      }
      return { id: row.id, contentHash: documentSetHash(documents), documents };
    });
  const listed = listRevisions(db, version).map(({ snapshotHash, ...row }) => ({
    ...row,
    snapshot: snapshotHash,
  }));
  // A checkpoint that changed only a private source's part (an import or
  // edit of it) carries a fixed label and source: its own may name it.
  const sharedHash = new Map(
    snapshots.map((s) => [String(s.id), s.contentHash]),
  );
  const snapshotOf = new Map(listed.map((r) => [r.id, r.snapshot]));
  const privateOnly = (r: (typeof listed)[number]) => {
    const snapshot = String(r.snapshot);
    if (!holdsLocal.has(snapshot)) return false;
    const parent =
      r.parentId == null ? undefined : snapshotOf.get(String(r.parentId));
    return parent === undefined
      ? registriesOnly.has(snapshot)
      : parent !== snapshot &&
          sharedHash.get(String(parent)) === sharedHash.get(snapshot);
  };
  const revisions = listed.map((r) =>
    privateOnly(r)
      ? { ...r, label: privateChangeLabel, source: privateChangeSource }
      : r,
  );
  const all =
    version === 1
      ? db.prepare("SELECT hash,text FROM documents GROUP BY hash").all()
      : [...eachBlob(db, version)];
  // Only the texts the shared snapshots hold: a private text is in no blob.
  const used = new Set(
    snapshots.flatMap((s) => s.documents.map((d) => d.hash)),
  );
  const stored = new Set(all.map((b) => String(b.hash)));
  const blobs = local.size
    ? [
        ...all.filter((b) => used.has(String(b.hash))),
        ...[...sharedTexts]
          .filter(([key]) => !stored.has(key))
          .map(([key, value]) => ({ hash: key, text: value })),
      ]
    : all;
  const active = db
    .prepare("SELECT value FROM meta WHERE key='active'")
    .get()?.value;
  const draft = exportedDraft(db) as {
    document?: { path: string };
    target?: { document: string };
  } | null;
  const draftLocal =
    !!draft && local.has(draft.document?.path ?? draft.target?.document ?? "");
  return {
    archive: validateHistory({
      schema: "pymtheg.architecture-history/v4",
      active,
      snapshots,
      revisions,
      blobs,
      draft: draftLocal ? null : draft,
      design: exportDesignData(db),
    }),
    omittedPrivate: local.size,
  };
}

/** Commits an archive whose content was already validated, in one transaction. */
export function commitValidatedHistory(
  db: Database,
  version: number,
  archive: import("zod").infer<typeof historySchema>,
  expectedActive?: string | null,
) {
  beginImmediate(db);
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
    // Look each pair up rather than loading every stored review.
    const storedReview = db.prepare(
      "SELECT 1 AS found FROM checkpoint_reviews WHERE checkpoint=? AND against=?",
    );
    const newReviews = new Set<string>();
    let reviewBytes = 0;
    for (const checkpoint of archive.revisions)
      for (const against of checkpoint.reviewedAgainst ?? []) {
        const key = checkpoint.id + ":" + against;
        if (!newReviews.has(key) && !storedReview.get(checkpoint.id, against)) {
          newReviews.add(key);
          reviewBytes += Buffer.byteLength(checkpoint.id + against);
        }
      }
    let lineageBytes = reviewBytes;
    for (const checkpoint of archive.revisions) {
      const old = knownCheckpoint.get(checkpoint.id);
      // An archive exported without this store's private documents names a
      // change to them by a fixed label and source.
      const renamed =
        checkpoint.label === privateChangeLabel &&
        checkpoint.source === privateChangeSource;
      if (
        old &&
        (old.snapshot !== checkpoint.snapshot ||
          old.created !== checkpoint.created ||
          (!renamed &&
            (old.label !== checkpoint.label ||
              old.source !== checkpoint.source)))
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
        // An archive exported without this store's private documents holds
        // the snapshot in its shared form; the store keeps its own.
        if (
          documentSetHash(stored) !== snapshot.contentHash &&
          documentSetHash(
            sharedSnapshot(stored, storedText(db, version)).documents,
          ) !== snapshot.contentHash
        )
          throw new ArchitectureConflict(
            "A matching snapshot has different document content. Neither history was changed.",
          );
      }
    const additional =
      archive.blobs
        .filter((blob) => !known.has(blob.hash))
        .reduce((n, blob) => n + blobCost(db, version, blob.text), 0) +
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
    // The checkpoints this project lacked: what the import adds.
    const added = archive.revisions.filter(
      (checkpoint) => !knownCheckpoint.get(checkpoint.id),
    ).length;
    const putSnapshot = db.prepare(
        "INSERT OR IGNORE INTO revisions VALUES(?,?,?,?,?)",
      ),
      putDocument = db.prepare("INSERT OR IGNORE INTO documents VALUES(?,?,?)"),
      putCheckpoint = db.prepare(
        "INSERT OR IGNORE INTO checkpoints VALUES(?,?,?,?,?)",
      );
    for (const blob of archive.blobs)
      putBlob(db, version, blob.hash, blob.text);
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
    syncAcknowledgements(db);
    const design = mergeDesignData(db, archive.design);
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
      importedRevisions: added,
      active: current ?? archive.active,
      keptCurrent: !!current,
      recoveryDraftRetained: !!archive.draft,
      design,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
