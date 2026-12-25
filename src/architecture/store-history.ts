// SPDX-License-Identifier: MIT
/** Portable history archives: export, and the merge of a validated archive. */
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import type { DatabaseSync as Database } from "node:sqlite";
import { compareText } from "../shared/order.js";
import {
  acknowledgementSchema,
  mergeAcknowledgement,
} from "./acknowledgements.js";
import {
  HistoryArchiveTooLarge,
  documentSetHash,
  validateHistory,
  validateParentGraph,
  type historySchema,
} from "./history.js";
import { ArchitectureConflict, sourceRegistryPath } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import {
  historyHeadroom,
  retainedBytes,
  snapshotId,
} from "./store-accounting.js";
import { blobText, eachBlob, putBlob } from "./store-blobs.js";
import { snapshotDocumentWriter } from "./store-document-lists.js";
import { sharedSnapshot } from "./design-local.js";
import { beforeDesignCommit } from "./design-look.js";
import { headingRegistryPath } from "./headings.js";
import { lastSave, noteImported } from "./imported-saves.js";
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
  // Fail as soon as even the unescaped contents exceed the transport
  // bound. An old store may be many times the size of a portable archive.
  let bytes = 0;
  const count = (n: number) => {
    bytes += n;
    if (bytes > architectureLimits.archiveBytes)
      throw new HistoryArchiveTooLarge();
  };
  const snapshots = [];
  for (const row of db
    .prepare("SELECT id,index_json FROM revisions ORDER BY id")
    .iterate()) {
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
    const snapshot = {
      id: row.id,
      contentHash: documentSetHash(documents),
      documents,
    };
    count(Buffer.byteLength(JSON.stringify(snapshot)));
    snapshots.push(snapshot);
  }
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
  const used = local.size
    ? new Set(snapshots.flatMap((s) => s.documents.map((d) => d.hash)))
    : null;
  const all =
    version === 1
      ? db.prepare("SELECT hash,text FROM documents GROUP BY hash").iterate()
      : eachBlob(db, version);
  const blobs = [];
  for (const blob of all) {
    const key = String(blob.hash);
    if (used && !used.has(key)) continue;
    sharedTexts.delete(key);
    count(Buffer.byteLength(String(blob.text)));
    blobs.push(blob);
  }
  if (used)
    for (const [hash, text] of sharedTexts) {
      count(Buffer.byteLength(text));
      blobs.push({ hash, text });
    }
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
  checkSpace: () => void,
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
    const before = retainedBytes(db, version);
    const available = historyHeadroom(db.location()!);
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
    const knownSnapshot = db.prepare("SELECT 1 FROM revisions WHERE id=?");
    for (const snapshot of archive.snapshots)
      if (knownSnapshot.get(snapshot.id)) {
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
    // The checkpoints this project lacked: what the import adds.
    const added = archive.revisions.filter(
      (checkpoint) => !knownCheckpoint.get(checkpoint.id),
    ).length;
    const putSnapshot = db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?)"),
      putCheckpoint = db.prepare(
        "INSERT OR IGNORE INTO checkpoints VALUES(?,?,?,?,?)",
      );
    // Keep an existing blob's layout. A newer chunker might otherwise
    // insert parts that its unchanged manifest never references.
    const knownBlob = db.prepare("SELECT 1 FROM blobs WHERE hash=?");
    for (const blob of archive.blobs)
      if (!knownBlob.get(blob.hash)) putBlob(db, version, blob.hash, blob.text);
    // Oldest first, so that each snapshot is stored as its changes to one
    // near it. The archive lists them by ID.
    const snapshots = new Map(archive.snapshots.map((s) => [s.id, s]));
    const ordered = new Set(
      [...archive.revisions].reverse().map((r) => snapshots.get(r.snapshot)!),
    );
    const putDocuments = snapshotDocumentWriter(
      db,
      typeof current === "string" ? snapshotId(db, version, current) : null,
    );
    for (const snapshot of new Set([...ordered, ...archive.snapshots])) {
      if (knownSnapshot.get(snapshot.id)) continue;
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
      putDocuments(snapshot.id, snapshot.documents);
    }
    const last = lastSave(db);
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
    noteImported(db, last);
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
    if (retainedBytes(db, version) - before > available)
      throw Error(
        "Not enough space on the project volume for this history import.",
      );
    checkSpace();
    if (!current)
      db.prepare("INSERT INTO meta VALUES('active',?)").run(archive.active);
    if (!draft && archive.draft)
      db.prepare(
        "INSERT INTO authoring_draft VALUES('active',1,?) ON CONFLICT(key) DO UPDATE SET version=version+1,json=excluded.json",
      ).run(JSON.stringify(archive.draft));
    beforeDesignCommit(db);
    db.exec("COMMIT");
    return {
      importedRevisions: added,
      active: current ?? archive.active,
      keptCurrent: !!current,
      recoveryDraftRetained: !!archive.draft,
      design,
    };
  } catch (error) {
    throw rolledBack(db, error);
  }
}
