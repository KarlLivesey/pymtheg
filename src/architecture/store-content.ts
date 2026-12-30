// SPDX-License-Identifier: MIT
/** Saving checkpoints and reading their documents and indexes. */
import { beforeDesignCommit } from "./design-look.js";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import { randomUUID } from "node:crypto";
import type {
  DatabaseSync as Database,
  SQLOutputValue,
  StatementSync,
} from "node:sqlite";
import { hash } from "../shared/identity.js";
import { unpackText } from "../storage/packed-text.js";
import { originalMatch } from "../shared/document-search.js";
import { textPage } from "../shared/text-pages.js";
import { sharedProjectPath, sharedSourceLabel } from "../storage/paths.js";
import {
  recordedNow,
  commitIndexRecordStream,
  eachIndexRecord,
  type RecordedHistory,
} from "../storage/recorded-history.js";
import type { PreparedSave } from "./prepared-save.js";
import { documentSetHash } from "./history.js";
import { lineFound } from "../shared/opening.js";
import { writePlanRowsInSave } from "./plan-rows.js";
import {
  chunkedBlobDigest,
  chunkedStorage,
  putBlob,
  readBlobBeginning,
  readBlobRow,
} from "./store-blobs.js";
import { snapshotDocumentWriter } from "./store-document-lists.js";
import { StaleRevision, sourceRegistryPath } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import {
  documentSchema,
  indexArchitecture,
  type ArchitectureDocument,
  type ArchitectureIndex,
} from "./model.js";
import type { Frozen, FrozenIndex } from "./schema.js";
import {
  historyHeadroom,
  retainedBytes,
  snapshotId,
} from "./store-accounting.js";

/** Returns the stored view of an index for a checkpoint and its snapshot. */
export type PresentIndex = (
  chosen: string,
  snapshot: string,
  index: FrozenIndex,
  expectedContentHash?: string,
) => FrozenIndex;

export interface CheckpointOptions {
  /** Leave an unchanged document set as it is (no new checkpoint). */
  skipUnchanged?: boolean;
  /** Net retained bytes of a reviewed import, to reserve under the lock. */
  reserveBytes?: number;
  /** A new folder has a different random ID in separate CLI requests.
   * Defer compressing the registry containing it so preview and save agree. */
  newFolder?: boolean;
  /** Only on a preview's scratch database. Look up reused content from
   * earlier revisions before the first write is charged. */
  prepareMeasurement?: (
    snapshot: string,
    documents: readonly ArchitectureDocument[],
    hashes: ReadonlyMap<string, string>,
  ) => void;
  /** A write that belongs to the checkpoint, made in its transaction just
   * before it commits; a throw saves neither. */
  inTransaction?: (
    db: Database,
    recorded: RecordedHistory,
    checkpoint: string,
    parent: string | null,
  ) => void;
  /** A write made last in the checkpoint's transaction, after its records
   * are kept: as if made just after it, with no commit between. */
  atCommit?: (db: Database, checkpoint: string) => void;
}

export function saveCheckpoint(
  db: Database,
  recorded: RecordedHistory,
  version: number,
  projectRoot: string,
  present: PresentIndex,
  label: string,
  source: string,
  documents: ArchitectureDocument[],
  prepared?: FrozenIndex,
  expectedRevision?: string | null,
  options: CheckpointOptions = {},
) {
  const { snapshotHash, ...supplied } =
    prepared ?? indexArchitecture(documents);
  const index = { ...supplied, id: snapshotHash ?? supplied.id };
  const saved = writeCheckpoint(
    db,
    recorded,
    version,
    projectRoot,
    label,
    source,
    documents,
    {
      id: index.id,
      documents: index.documents,
      record: (checkpoint, snapshot, time) =>
        commitIndexRecordStream(
          recorded,
          eachIndexRecord(index),
          checkpoint,
          snapshot,
          time,
        ),
    },
    expectedRevision,
    options,
  );
  index.id = saved.snapshot;
  return present(
    saved.checkpoint,
    saved.snapshot,
    index,
    documentSetHash(index.documents),
  );
}

/** `saveCheckpoint` for a prepared save (prepared-save.ts): no index is
 * held or cached. Returns its ID, documents and index warnings. */
export function savePreparedCheckpoint(
  db: Database,
  recorded: RecordedHistory,
  version: number,
  projectRoot: string,
  label: string,
  source: string,
  documents: ArchitectureDocument[],
  prepared: PreparedSave,
  expectedRevision?: string | null,
  options: CheckpointOptions = {},
) {
  const saved = writeCheckpoint(
    db,
    recorded,
    version,
    projectRoot,
    label,
    source,
    documents,
    {
      id: prepared.id,
      documents: prepared.documents,
      record: (checkpoint, snapshot, time) =>
        prepared.record(recorded, checkpoint, snapshot, time),
    },
    expectedRevision,
    options,
  );
  return {
    id: saved.checkpoint,
    documents: prepared.documents,
    warnings: prepared.warnings,
  };
}

/** A checkpoint's snapshot as a save writes it: its identity, its
 * documents' hashes, and how recorded history takes it in. */
interface SnapshotToSave {
  id: string;
  documents: readonly { path: string; hash: string }[];
  record: (checkpoint: string, snapshot: string, time: string) => void;
}

/** Writes the checkpoint; returns its ID (the active one when an unchanged
 * document set is skipped) and its snapshot's. */
function writeCheckpoint(
  db: Database,
  recorded: RecordedHistory,
  version: number,
  projectRoot: string,
  label: string,
  source: string,
  documents: ArchitectureDocument[],
  saved: SnapshotToSave,
  expectedRevision?: string | null,
  options: CheckpointOptions = {},
): { checkpoint: string; snapshot: string } {
  if (!label.trim() || label.length > 160)
    throw Error("Choose a revision name of 1–160 characters");
  // A caller from outside the types may give none: then it is not known.
  source = sharedSourceLabel(projectRoot, source || "Not said");
  for (const document of documents)
    if (sharedProjectPath(projectRoot, document.path) !== document.path)
      throw Error("Use project-relative shared document paths");
  let snapshotId = saved.id;
  // The source documents are authoritative. Persist a tiny rebuild marker,
  // not another multi-megabyte derived projection for every small edit.
  const hashes = new Map(saved.documents.map((d) => [d.path, d.hash]));
  beginImmediate(db);
  try {
    const active =
      db.prepare("SELECT value FROM meta WHERE key='active'").get()?.value ??
      null;
    if (expectedRevision !== undefined && active !== expectedRevision)
      throw new StaleRevision(
        "The current architecture changed since this operation began. This operation did not replace the saved version. Refresh the current revision before retrying.",
      );
    let previousSnapshot: string | null = null;
    if (typeof active === "string") {
      const current = db
        .prepare("SELECT snapshot FROM checkpoints WHERE id=?")
        .get(active)?.snapshot;
      if (typeof current === "string") previousSnapshot = current;
      if (typeof current === "string" && current !== snapshotId) {
        const previous = db
          .prepare("SELECT path,hash FROM documents WHERE revision=?")
          .all(current)
          .map((d) => ({ path: String(d.path), hash: String(d.hash) }));
        if (documentSetHash(previous) === documentSetHash(saved.documents))
          snapshotId = current;
      }
      if (options.skipUnchanged && current === snapshotId) {
        db.exec("COMMIT");
        return { checkpoint: active, snapshot: snapshotId };
      }
    }
    // The writer holds the lock until commit. Other history writes may
    // have used space since review without changing the active revision.
    options.prepareMeasurement?.(snapshotId, documents, hashes);
    const before = retainedBytes(db, version);
    const available = historyHeadroom(db.location()!);
    if (options.reserveBytes !== undefined && options.reserveBytes > available)
      throw Error(
        "There is no longer room for this import. Preview the files again.",
      );
    const projectionMarker = JSON.stringify({
      indexVersion: 0,
      id: snapshotId,
      contentHash: documentSetHash(saved.documents),
    });
    const existing = db
      .prepare("SELECT id FROM revisions WHERE id=?")
      .get(snapshotId);
    const existingBlob = db.prepare("SELECT hash FROM blobs WHERE hash=?");
    const novel = new Map(
      existing
        ? []
        : documents
            .filter((d) => !existingBlob.get(hashes.get(d.path)!))
            .map((d) => [hashes.get(d.path)!, d.text]),
    );
    const created = recordedNow(recorded),
      id = hash("checkpoint:" + randomUUID());
    if (!existing) {
      // Charge the transaction's actual rows. Two new documents can share
      // chunks, and only recording the checkpoint reveals the index delta.
      const registry = options.newFolder
        ? hashes.get(sourceRegistryPath)
        : undefined;
      for (const [key, text] of novel)
        if (key !== registry) putBlob(db, version, key, text);
      // Insert the registry last so this transaction can defer just its
      // random folder ID without skipping any other content at compaction.
      if (registry && novel.has(registry)) {
        db.prepare("INSERT INTO blobs(hash,text) VALUES(?,?)").run(
          registry,
          novel.get(registry)!,
        );
        db.exec("INSERT INTO meta VALUES('defer-registry', '1')");
      }
      db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?)").run(
        snapshotId,
        label,
        created,
        source,
        projectionMarker,
      );
      snapshotDocumentWriter(db, previousSnapshot)(snapshotId, saved.documents);
    }
    db.prepare("INSERT INTO checkpoints VALUES(?,?,?,?,?)").run(
      id,
      snapshotId,
      label,
      created,
      source,
    );
    db.prepare("INSERT INTO checkpoint_log(checkpoint) VALUES(?)").run(id);
    db.prepare("INSERT INTO checkpoint_parents VALUES(?,?)").run(id, active);
    db.prepare(
      "INSERT INTO meta VALUES('active',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run(id);
    // The planning rows follow the checkpoint in its own transaction.
    writePlanRowsInSave(
      db,
      snapshotId,
      documents,
      (path) => hashes.get(path)!,
      id,
    );
    options.inTransaction?.(
      db,
      recorded,
      id,
      active === null ? null : String(active),
    );
    saved.record(id, snapshotId, created);
    // Check disk space again if the caller adds more rows after recording.
    if (options.atCommit) {
      options.atCommit(db, id);
      recorded.quota();
    }
    if (retainedBytes(db, version) - before > available)
      throw Error(
        "Not enough space on the project volume for this checkpoint.",
      );
    if (options.newFolder)
      db.exec("DELETE FROM meta WHERE key='defer-registry'");
    beforeDesignCommit(db);
    db.exec("COMMIT");
    return { checkpoint: id, snapshot: snapshotId };
  } catch (error) {
    throw rolledBack(db, error);
  }
}

/** The stored index JSON of a checkpoint (default: the active one). */
export function indexRecord(db: Database, version: number, id?: string) {
  const chosen =
    id ?? db.prepare("SELECT value FROM meta WHERE key='active'").get()?.value;
  if (typeof chosen !== "string") return null;
  const snapshot = snapshotId(db, version, chosen);
  if (!snapshot) return null;
  const row = db
    .prepare("SELECT index_json FROM revisions WHERE id=?")
    .get(snapshot);
  if (typeof row?.index_json !== "string") return null;
  return { chosen, snapshot, json: row.index_json };
}

/** A copy of an index's objects and arrays, for a caller that may change
 * it. Its strings never change, so they are shared rather than copied: a
 * copy costs a visit per object, not per byte of document text. */
export function copyIndex(index: FrozenIndex): ArchitectureIndex {
  return copyTree(index) as ArchitectureIndex;
}
/** Freezes `value`'s objects and arrays throughout (one visit each);
 * strings are immutable already. */
function freezeTree<T>(value: T): Frozen<T> {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freezeTree(item);
  }
  return value as Frozen<T>;
}
function copyTree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyTree);
  if (value === null || typeof value !== "object") return value;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) copy[key] = copyTree(item);
  return copy;
}

/** Checks a revision's documents against its recorded identity: a mismatch
 * is refused; a legacy snapshot whose checksum this locale cannot rebuild
 * is read with the warning returned. */
export function snapshotIdentityWarning(
  documents: readonly { path: string; hash: string }[],
  snapshot: string,
  expectedContentHash: string | undefined,
): string | undefined {
  const canonical = documentSetHash(documents);
  if (expectedContentHash !== undefined) {
    if (canonical !== expectedContentHash)
      throw Error("Stored architecture document identity mismatch");
    return undefined;
  }
  if (canonical === snapshot) return undefined;
  const legacy = hash(
    JSON.stringify(
      [...documents]
        .sort((a, b) => a.path.localeCompare(b.path))
        .map((d) => [d.path, d.hash]),
    ),
  );
  return legacy === snapshot
    ? undefined
    : "Legacy snapshot ordering was not recorded. Individual document hashes were checked; the original snapshot checksum cannot be reconstructed in this locale. Re-export to retain a portable content checksum.";
}

/** Checks a loaded index against its recorded identity, caches it and returns a copy. */
export const presentIndex: (
  cache: Map<string, FrozenIndex>,
  ...rest: Parameters<PresentIndex>
) => ArchitectureIndex = (cache, ...rest) =>
  copyIndex(keepIndex(cache, ...rest));

/** `presentIndex` without the copy: the cached index itself, which a
 * caller must not change or hand on. It is frozen, objects and arrays
 * throughout: a reader that would change it fails there (a TypeError, as
 * modules run strict) rather than changing what later reads are given. */
export function keepIndex(
  cache: Map<string, FrozenIndex>,
  chosen: string,
  snapshot: string,
  index: FrozenIndex,
  expectedContentHash?: string,
): FrozenIndex {
  const warning = snapshotIdentityWarning(
    index.documents,
    snapshot,
    expectedContentHash,
  );
  const view = freezeTree({
    ...index,
    // A list of its own: `index` may be a kept one, saved again.
    ...(warning ? { warnings: [...index.warnings, warning] } : {}),
    id: chosen,
    snapshotHash: snapshot,
  });
  cache.set(chosen, view);
  while (cache.size > 3) cache.delete(cache.keys().next().value!);
  return view;
}

// Reading a revision whole runs these once per document, and SQLite takes
// longer to prepare one than to run it.
const documentReads = new WeakMap<Database, Map<string, StatementSync>>();
function documentRead(db: Database, sql: string) {
  let kept = documentReads.get(db);
  if (!kept) {
    kept = new Map<string, StatementSync>();
    documentReads.set(db, kept);
  }
  let statement = kept.get(sql);
  if (!statement) kept.set(sql, (statement = db.prepare(sql)));
  return statement;
}

export function readDocument(
  db: Database,
  version: number,
  revision: string,
  path: string,
): ArchitectureDocument {
  const document = findDocument(db, version, revision, path);
  if (!document) throw Error("Document is not in this architecture revision");
  return document;
}

/** Only an absent document is optional. Unknown revisions and corrupt
 * contents still fail the read. */
export function findDocument(
  db: Database,
  version: number,
  revision: string,
  path: string,
): ArchitectureDocument | undefined {
  const snapshot = snapshotId(db, version, revision);
  if (!snapshot) throw Error("Unknown architecture revision");
  const row = documentRead(
    db,
    `${documentSelect(version)} WHERE revision=? AND path=?`,
  ).get(snapshot, path);
  return row && checkedDocument(db, version, row);
}

// A missing blob must still reach the corruption check, even in a scan.
function documentSelect(version: number) {
  if (version === 1) return "SELECT path,hash,text FROM documents";
  const parts = chunkedStorage(version) ? ",b.parts" : "";
  return `SELECT d.path,d.hash,b.text${parts} FROM documents d LEFT JOIN blobs b ON b.hash=d.hash`;
}

function checkedDocument(
  db: Database,
  version: number,
  row: Record<string, SQLOutputValue>,
) {
  const text = version === 1 ? row.text : readBlobRow(db, row);
  if (typeof text !== "string" || hash(text) !== row.hash)
    throw Error("Stored architecture document is corrupt");
  return documentSchema.parse({ path: row.path, text });
}

const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
/** The first `length` characters of some Markdown documents of a revision,
 * those after `after` in path order, and after which to go on; read without
 * their whole texts, and so without the check of their hashes. */
export function documentBeginnings(
  db: Database,
  version: number,
  revision: string,
  after: string,
  length: number,
): { beginnings: [path: string, text: string][]; next: string | null } {
  const rows = db
    .prepare(
      `${documentSelect(version)} WHERE revision=? AND path > ? ORDER BY path LIMIT 200`,
    )
    .all(snapshotId(db, version, revision), after);
  return {
    beginnings: rows.flatMap((row): [string, string][] => {
      const path = String(row.path);
      if (!isMarkdown(path)) return [];
      const text = version === 1 ? row.text : readBlobBeginning(db, row);
      return typeof text === "string" ? [[path, text.slice(0, length)]] : [];
    }),
    next: rows.length < 200 ? null : String(rows.at(-1)!.path),
  };
}

/** `readDocument`'s refusals for every document of a revision, in path
 * order, for a UTF-8 database: read in one pass, one document at a time. A
 * chunked text is hashed chunk by chunk, never joined. One that is not as
 * it should be is read as `readDocument` reads it, so any refusal is the
 * read's own. */
export function checkDocumentsUtf8(
  db: Database,
  version: number,
  revision: string,
  snapshot: string,
): void {
  const rows = db
    .prepare(`${documentSelect(version)} WHERE revision=? ORDER BY path`)
    .iterate(snapshot);
  for (const row of rows) {
    const digest =
      row.parts == null
        ? wholeTextDigest(row.text)
        : chunkedBlobDigest(db, version, String(row.hash));
    if (
      !digest ||
      digest.length > architectureLimits.documentBytes ||
      digest.hash !== row.hash
    )
      readDocument(db, version, revision, String(row.path));
    else documentSchema.shape.path.parse(row.path);
  }
}
/** The hash and length of a text stored whole; null when it cannot be read. */
function wholeTextDigest(stored: SQLOutputValue | undefined) {
  try {
    const text = unpackText(stored, architectureLimits.documentBytes);
    return { hash: hash(text), length: text.length };
  } catch {
    return null;
  }
}

// The first page checks every document to count the matches. Keep just
// the position for the next page, valid only in that same database state.
const nextSearch = new WeakMap<
  Database,
  {
    state: string;
    revision: string;
    needle: string;
    offset: number;
    path: string;
    total: number;
  }
>();

/** One page of documents in a known revision whose path or text contains `query`. */
export function searchPage(
  db: Database,
  version: number,
  revision: string,
  query: string,
  offset = 0,
  limit = 100,
  state?: string,
) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw Error(
      "Search requires a nonnegative offset and a limit from 1 to 100",
    );
  if (!query.trim())
    return { total: 0, offset, limit, nextOffset: null, matches: [] };
  if (query.length > 256) throw Error("Search must be at most 256 characters");
  // A match can straddle chunks. Read one document at a time and keep
  // only the selected page of snippets, including for compressed storage.
  const needle = query.toLowerCase();
  const last = nextSearch.get(db);
  const resume =
    last &&
    last.state === state &&
    last.revision === revision &&
    last.needle === needle &&
    last.offset === offset
      ? last
      : undefined;
  const snapshot = snapshotId(db, version, revision);
  const documents = db.prepare(
    `${documentSelect(version)} WHERE revision=? AND path NOT GLOB '.pymtheg*'${
      resume ? " AND path > ?" : ""
    } ORDER BY path`,
  );
  const rows = resume
    ? documents.iterate(snapshot, resume.path)
    : documents.iterate(snapshot);
  const matches = [];
  let seen = resume ? offset : 0;
  for (const row of rows) {
    const { path, text } = checkedDocument(db, version, row);
    // Outside the page a path match is enough to count the document.
    // On the page a text match still determines the snippet.
    if (seen < offset || matches.length >= limit) {
      if (
        path.toLowerCase().includes(needle) ||
        text.toLowerCase().includes(needle)
      )
        seen++;
      continue;
    }
    const lower = text.toLowerCase();
    const found = lower.indexOf(needle);
    if (found < 0 && !path.toLowerCase().includes(needle)) continue;
    seen++;
    const match = originalMatch(text, lower, found, needle.length);
    const at = match?.start ?? 0;
    let start = Math.max(0, at - 80);
    // Leave a whole character at each edge and include even a long match.
    if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]!)) start--;
    const end = Math.max(at + 180, match?.end ?? 0);
    const snippet = textPage(text, start, end - start).text;
    const line =
      match && isMarkdown(path)
        ? lineFound(text, match.start, match.end)
        : undefined;
    matches.push({
      path,
      snippet: (start ? "…" : "") + snippet,
      ...(line ? { line } : {}),
    });
    if (resume && (matches.length === limit || seen === resume.total)) break;
  }
  const total = resume?.total ?? seen;
  const nextOffset =
    offset + matches.length < total ? offset + matches.length : null;
  if (state !== undefined && nextOffset !== null)
    nextSearch.set(db, {
      state,
      revision,
      needle,
      offset: nextOffset,
      path: matches.at(-1)!.path,
      total,
    });
  else nextSearch.delete(db);
  return { total, offset, limit, matches, nextOffset };
}
