// SPDX-License-Identifier: MIT
/** Additive shared identities and immutable change receipts. No archive migration or sync. */
import { randomUUID, hash as oneShot } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  architectureIndexVersion,
  indexSchema,
  type ArchitectureIndex,
} from "../architecture/schema.js";
import { packageVersion } from "../shared/package-version.js";
export interface Origin {
  machine: string;
  actor: string;
  author: string;
}
export interface HistoryWriter {
  origin: Origin;
  now: () => string;
}
export interface SharedRecord {
  id: string;
  kind: string;
  key: string;
  hash: string | null;
  previous?: string;
}
export interface RecordedChange {
  id: string;
  sequence: number;
  origin: Origin;
  time: string;
  checkpoint: string | null;
  changes: { record: string; before: string | null; after: string | null }[];
}
const digest = (value: unknown) =>
  oneShot("sha256", JSON.stringify(value), "hex");

/** Digests of indexed entities kept from the latest index recorded, so the
 * next one digests only what changed. An entity's large text (a document's
 * search text) costs most of its digest, so the kept digest is found by the
 * entity's JSON with its large top-level strings marked, and reused only
 * when those strings, field by field, are equal too: then the JSON, and so
 * the digest, is the same. */
const largeText = 1024;
const marked = "\u0000large text\u0000";
let keptDigests = new Map<string, { large: string[]; digest: string }>();
function indexDigest(
  value: object,
  used: Map<string, { large: string[]; digest: string }>,
): string {
  const large: string[] = [];
  const shallow: Record<string, unknown> = {};
  for (const [field, item] of Object.entries(value)) {
    const big = typeof item === "string" && item.length > largeText;
    if (big) large.push(field, item);
    shallow[field] = big ? marked : item;
  }
  // Only an entity with large text is worth keeping: any other costs as
  // much to look up (its JSON) as to digest, and kept for every entity of a
  // large design the cache would hold the design's whole text.
  if (!large.length) return digest(value);
  const key = JSON.stringify(shallow);
  const kept = used.get(key) ?? keptDigests.get(key);
  const same =
    kept?.large.length === large.length &&
    kept.large.every((item, i) => item === large[i]);
  const found = same ? kept.digest : digest(value);
  used.set(key, { large, digest: found });
  return found;
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Logical commit sequence first, then origin and random change ID; timestamps never order changes. */
export function compareRecordedChanges(
  a: RecordedChange,
  b: RecordedChange,
): number {
  return (
    a.sequence - b.sequence ||
    compare(a.origin.machine, b.origin.machine) ||
    compare(a.origin.actor, b.origin.actor) ||
    compare(a.id, b.id)
  );
}
export function initializeRecordedHistory(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS shared_record_ids(kind TEXT,key TEXT,id TEXT NOT NULL UNIQUE,hash TEXT,PRIMARY KEY(kind,key));
    CREATE TABLE IF NOT EXISTS shared_record_lineage(id TEXT PRIMARY KEY,kind TEXT NOT NULL,key TEXT NOT NULL,previous TEXT);
    CREATE TABLE IF NOT EXISTS recorded_changes(id TEXT PRIMARY KEY,sequence INTEGER NOT NULL,body TEXT NOT NULL,change_count INTEGER,first_record TEXT,part_count INTEGER);
    CREATE INDEX IF NOT EXISTS recorded_changes_sequence ON recorded_changes(sequence);
    CREATE TABLE IF NOT EXISTS recorded_change_parts(change TEXT NOT NULL,part INTEGER NOT NULL,text TEXT NOT NULL,PRIMARY KEY(change,part)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS recorded_change_parts_gone AFTER DELETE ON recorded_changes BEGIN DELETE FROM recorded_change_parts WHERE change = OLD.id; END;`);
  // An older store's changes gain how many record changes each holds and
  // its first record, read from their texts (whole: none is in parts, so
  // none has a part count).
  if (!hasChangeFacts(db))
    db.exec(`ALTER TABLE recorded_changes ADD COLUMN change_count INTEGER;
      ALTER TABLE recorded_changes ADD COLUMN first_record TEXT;
      ALTER TABLE recorded_changes ADD COLUMN part_count INTEGER;
      UPDATE recorded_changes SET change_count = json_array_length(body,'$.changes'), first_record = json_extract(body,'$.changes[0].record') WHERE json_valid(body);`);
  indexRecordTriggers(db, true);
}
/** Whether the recorded changes carry how many record changes each holds,
 * its first record and how many parts its text has beyond its row
 * (`change_count`, `first_record`, `part_count`, none when NULL): an older
 * store's do once it is written (`initializeRecordedHistory`). A change
 * whose text could not be read as JSON then has no count or first record. */
export const hasChangeFacts = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM pragma_table_info('recorded_changes')")
    .all()
    .some((column) => column.name === "first_record");
/** Any write to the index records but a commit of them (which sets or
 * clears the mark itself, and so goes without these) clears the mark: so do
 * writers that never knew of it. */
const triggers = [
  ["INSERT", "new.kind"],
  ["UPDATE", "old.kind IN ('document','entity','link') OR new.kind"],
  ["DELETE", "old.kind"],
] as const;
function indexRecordTriggers(db: DatabaseSync, on: boolean) {
  for (const [event, row] of triggers) {
    const name = `index_records_${event.toLowerCase()}`;
    db.exec(
      on
        ? `CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${event} ON shared_record_ids WHEN ${row} IN ('document','entity','link') BEGIN DELETE FROM meta WHERE key='${indexRecordsMark}'; END;`
        : `DROP TRIGGER IF EXISTS ${name};`,
    );
  }
}
/** Beside the index records (document, entity and link), the snapshot
 * whose records they are, as this version indexes it with its documents in
 * the order a stored revision reads them (by path): its records then follow
 * from the snapshot alone, as the head a save compares with gives them.
 * Each commit of records indexed in that order sets it, any other commit of
 * them removes it, and any other write to them clears it
 * (`initializeRecordedHistory`'s triggers). */
const indexRecordsMark = "index_records";
const recordsOfSnapshot = (snapshot: string) =>
  JSON.stringify([snapshot, architectureIndexVersion, packageVersion]);
function markIndexRecords(
  db: DatabaseSync,
  snapshot: string,
  paths: Iterable<string>,
) {
  let last: Buffer | undefined;
  let stored = true;
  for (const path of paths) {
    const bytes = Buffer.from(path);
    if (last && Buffer.compare(last, bytes) >= 0) stored = false;
    last = bytes;
  }
  if (stored)
    db.prepare(
      "INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run(indexRecordsMark, recordsOfSnapshot(snapshot));
  else db.prepare("DELETE FROM meta WHERE key = ?").run(indexRecordsMark);
}
/** Whether the index records the store holds are those of snapshot
 * `snapshot` (`markIndexRecords`). */
export const holdsRecordsOf = (db: DatabaseSync, snapshot: string) =>
  db.prepare("SELECT value FROM meta WHERE key = ?").get(indexRecordsMark)
    ?.value === recordsOfSnapshot(snapshot);
export function recordedHistoryBytes(db: DatabaseSync): number {
  if (
    !db
      .prepare("SELECT name FROM sqlite_master WHERE name='recorded_changes'")
      .get()
  )
    return 0;
  const lineageBytes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE name='shared_record_lineage'",
    )
    .get()
    ? Number(
        db
          .prepare(
            "SELECT coalesce(sum(length(CAST(id||kind||key||coalesce(previous,'') AS BLOB))),0) AS n FROM shared_record_lineage",
          )
          .get()!.n,
      )
    : 0;
  return (
    lineageBytes +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(CAST(body AS BLOB))),0) AS n FROM recorded_changes",
        )
        .get()!.n,
    ) +
    (hasParts(db)
      ? Number(
          db
            .prepare(
              "SELECT coalesce(sum(length(CAST(text AS BLOB))),0) AS n FROM recorded_change_parts",
            )
            .get()!.n,
        )
      : 0) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(CAST(kind||key||id||coalesce(hash,'') AS BLOB))),0) AS n FROM shared_record_ids",
        )
        .get()!.n,
    )
  );
}
/** Record identities with the identities they replaced (`previous`), in ID
 * order: every kind, or only `kinds`. */
export function recordedRecords(
  db: DatabaseSync,
  kinds?: readonly string[],
): SharedRecord[] {
  const only = kinds
    ? ` WHERE kind IN (${kinds.map(() => "?").join(",")})`
    : "";
  const records = db
    .prepare(
      `SELECT id,kind,key,hash FROM shared_record_ids${only} ORDER BY id`,
    )
    .all(...(kinds ?? [])) as unknown as SharedRecord[];
  if (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name='shared_record_lineage'",
      )
      .get()
  ) {
    const byId = new Map(records.map((record) => [record.id, record]));
    for (const row of db
      .prepare(`SELECT id,kind,key,previous FROM shared_record_lineage${only}`)
      .all(...(kinds ?? []))) {
      const record = byId.get(String(row.id)) ?? {
        id: String(row.id),
        kind: String(row.kind),
        key: String(row.key),
        hash: null,
      };
      if (row.previous !== null) record.previous = String(row.previous);
      if (!byId.has(record.id)) records.push(record);
    }
    records.sort((a, b) => compare(a.id, b.id));
  }
  return records;
}
const hasHistory = (db: DatabaseSync) =>
  !!db
    .prepare("SELECT name FROM sqlite_master WHERE name='recorded_changes'")
    .get();
export function exportRecordedHistory(db: DatabaseSync) {
  if (!hasHistory(db))
    return {
      schema: "pymtheg.recorded-history/v1" as const,
      records: [] as SharedRecord[],
      changes: [] as RecordedChange[],
    };
  const records = recordedRecords(db);
  const changes = recordedChangeList(db);
  return { schema: "pymtheg.recorded-history/v1" as const, records, changes };
}
/** Every recorded change in order, without the record identities (which a
 * design's own export reads by its kinds alone). */
export function recordedChangeList(db: DatabaseSync): RecordedChange[] {
  if (!hasHistory(db)) return [];
  const changes: RecordedChange[] = [];
  for (const [, text] of recordedChangeTexts(db))
    changes.push(JSON.parse(text) as RecordedChange);
  return changes.sort(compareRecordedChanges);
}
/** A recorded change's text as it was written, or undefined when there is
 * no such change (`recordedChangeTexts`). */
export function recordedChangeText(
  db: DatabaseSync,
  id: string,
): string | undefined {
  for (const [, text] of recordedChangeTexts(db, id)) return text;
  return undefined;
}
/** Each recorded change's ID and text as it was written, one at a time:
 * its row's text, then its parts in order (a long change is stored in
 * parts, `commit`). A part missing, or more or fewer parts than the row
 * records, is a damaged store, refused. */
export function* recordedChangeTexts(
  db: DatabaseSync,
  id?: string,
): Generator<[string, string]> {
  const one = id === undefined ? "" : " WHERE r.id = ?";
  const count = hasChangeFacts(db) ? "coalesce(r.part_count,0)" : "0";
  const rows = (
    hasParts(db)
      ? db.prepare(
          `SELECT r.id,r.body,${count} AS parts,p.part,p.text FROM recorded_changes r LEFT JOIN recorded_change_parts p ON p.change = r.id${one} ORDER BY r.id,p.part`,
        )
      : db.prepare(
          `SELECT r.id,r.body,0 AS parts,NULL AS part,NULL AS text FROM recorded_changes r${one}`,
        )
  ).iterate(...(id === undefined ? [] : [id]));
  let current: { id: string; parts: number; pieces: string[] } | undefined;
  const whole = (change: NonNullable<typeof current>): [string, string] => {
    if (change.pieces.length !== change.parts + 1)
      throw Error(
        `Recorded history is damaged: change ${change.id} has ${change.pieces.length - 1} of its ${change.parts} parts`,
      );
    return [change.id, change.pieces.join("")];
  };
  for (const row of rows) {
    const rowId = String(row.id);
    if (current?.id !== rowId) {
      if (current) yield whole(current);
      current = {
        id: rowId,
        parts: Number(row.parts),
        pieces: [String(row.body)],
      };
    }
    if (row.part === null) continue;
    if (Number(row.part) !== current.pieces.length)
      throw Error(
        `Recorded history is damaged: change ${rowId} lacks part ${current.pieces.length}`,
      );
    current.pieces.push(String(row.text));
  }
  if (current) yield whole(current);
}
/** A recorded change's count of record changes and its first record, or
 * undefined when there is no such change or it has no count
 * (`hasChangeFacts`). */
export function recordedChangeFacts(
  db: DatabaseSync,
  id: string,
): { count: number; first: string | null } | undefined {
  if (!hasChangeFacts(db)) return undefined;
  const row = db
    .prepare(
      "SELECT change_count,first_record FROM recorded_changes WHERE id = ?",
    )
    .get(id);
  if (!row || row.change_count === null) return undefined;
  return {
    count: Number(row.change_count),
    first: row.first_record === null ? null : String(row.first_record),
  };
}
const hasParts = (db: DatabaseSync) =>
  !!db
    .prepare(
      "SELECT name FROM sqlite_master WHERE name='recorded_change_parts'",
    )
    .get();
/** All writes require the feature's existing transaction, so rollback includes receipts and IDs. */
export interface RecordedHistory {
  readonly db: DatabaseSync;
  readonly writer: HistoryWriter;
  readonly quota: () => void;
}
export function createRecordedHistory(
  db: DatabaseSync,
  writer: HistoryWriter,
  quota: () => void,
): RecordedHistory {
  if (Object.keys(writer.origin).sort().join() !== "actor,author,machine")
    throw Error("Invalid history origin");
  for (const value of Object.values(writer.origin))
    if (typeof value !== "string" || !value.trim() || value.length > 200)
      throw Error("Invalid history origin");
  return { db, writer: { ...writer, origin: { ...writer.origin } }, quota };
}
export function recordedNow(history: RecordedHistory): string {
  const time = history.writer.now();
  if (typeof time !== "string" || !Number.isFinite(Date.parse(time)))
    throw Error("Invalid recorded change time");
  return time;
}
/** Records one change. A caller recording many in one transaction passes
 * `checkQuota` false and checks `history.quota()` once before it commits:
 * the check sums every retained byte, so once per change cost a batch time
 * in proportion to the whole design for each of its changes. */
export function recordChange(
  history: RecordedHistory,
  kind: string,
  key: string,
  value: unknown,
  checkpoint: string | null,
  checkQuota = true,
) {
  commit(
    history,
    [[kind, key, value === null ? null : digest(value)]],
    checkpoint,
    false,
    undefined,
    checkQuota,
  );
}
export function captureIndex(
  history: RecordedHistory,
  index: ArchitectureIndex,
  checkpoint: string,
  time: string,
) {
  commitIndexRecordStream(
    history,
    eachIndexRecord(index),
    checkpoint,
    index.id,
    time,
  );
}

/** The records recorded history keeps of an index, flat: the kind, key
 * and digest of each in turn, one array of strings (cheap to pass between
 * threads). */
export type IndexRecords = string[];
/** One of them: kind, key and digest. */
export type IndexRecord = [string, string, string];
/** Each record of a flat array, in turn. */
export function* triples(records: IndexRecords): Generator<IndexRecord> {
  for (let i = 0; i < records.length; i += 3)
    yield [records[i]!, records[i + 1]!, records[i + 2]!];
}

/** The records recorded history keeps of an index: each document, entity
 * and link with its digest. Made where the index is (the architecture worker
 * for a save), so only these records travel. Every save path digests one
 * form, the index schema's: an index as indexing made it (a design folder
 * loaded by a command) and one read back or prepared (Studio) give an
 * unchanged entity the same digest. */
export function indexRecords(made: ArchitectureIndex): IndexRecords {
  const records: IndexRecords = [];
  for (const record of eachIndexRecord(made)) records.push(...record);
  return records;
}
/** `indexRecords` a record at a time: none of them held. */
export function* eachIndexRecord(
  made: ArchitectureIndex,
): Generator<IndexRecord> {
  const used = new Map<string, { large: string[]; digest: string }>();
  yield* eachRecord(made.documents, made.entities, made.edges, used);
  keptDigests = used;
}

/** The records `indexRecords` makes of these documents, entities and edges
 * (each in index order): of a whole index, or of the entities and edges of
 * some documents' IDs (record-changes.ts), every edge a document's ID has
 * included. */
export function recordsOf(
  documents: ArchitectureIndex["documents"],
  entities: readonly ArchitectureIndex["entities"][number][],
  edges: readonly ArchitectureIndex["edges"][number][],
  used = new Map<string, { large: string[]; digest: string }>(),
): IndexRecords {
  const records: IndexRecords = [];
  for (const record of eachRecord(documents, entities, edges, used))
    records.push(...record);
  return records;
}

/** `recordsOf`, a record at a time: an index's entities and edges read as
 * they come (a view's, streamed), none held. */
export function* eachRecord(
  documents: ArchitectureIndex["documents"],
  entities: Iterable<ArchitectureIndex["entities"][number]>,
  edges: Iterable<ArchitectureIndex["edges"][number]>,
  used = new Map<string, { large: string[]; digest: string }>(),
): Generator<IndexRecord> {
  for (const d of documents) yield ["document", d.path, d.hash];
  const entity = indexSchema.shape.entities.element,
    edge = indexSchema.shape.edges.element;
  for (const read of entities) {
    const e = entity.parse(read);
    yield ["entity", JSON.stringify([e.document, e.id]), indexDigest(e, used)];
  }
  const duplicates = new Map<string, number>();
  for (const read of edges) {
    const e = edge.parse(read);
    const key = JSON.stringify([
      e.document,
      e.from,
      e.to || e.targetName,
      e.kind,
    ]);
    const ordinal = duplicates.get(key) ?? 0;
    duplicates.set(key, ordinal + 1);
    yield ["link", JSON.stringify([key, ordinal]), digest(e)];
  }
}

/** What committing `next` after `head` (each `indexRecords`) changes: the
 * records it holds differently or newly, and the keys of those it no longer
 * holds. A key held twice counts once, its first, as a commit counts it. */
export function recordChanges(
  head: IndexRecords,
  next: IndexRecords,
): { changed: IndexRecords; gone: [string, string][] } {
  const held = (records: IndexRecords) => {
    const map = new Map<string, IndexRecord>();
    for (const record of triples(records)) {
      const token = record[0] + "\0" + record[1];
      if (!map.has(token)) map.set(token, record);
    }
    return map;
  };
  const before = held(head),
    after = held(next);
  const changed: IndexRecords = [];
  for (const [token, record] of after)
    if (before.get(token)?.[2] !== record[2]) changed.push(...record);
  const gone: [string, string][] = [];
  for (const [token, [kind, key]] of before)
    if (!after.has(token)) gone.push([kind, key]);
  return { changed, gone };
}

/** The mark of a store whose recorded digests are all in the index
 * schema's form (`indexRecords`). */
export const digestFormMark = "recordedDigestForm";
const digestForm = "index-schema";

/** Whether the store's recorded digests are known to be in the one form. */
export function digestFormCurrent(db: DatabaseSync): boolean {
  return (
    db.prepare("SELECT value FROM meta WHERE key = ?").get(digestFormMark)
      ?.value === digestForm
  );
}

/** Once per store: a store written before every save path digested the
 * index schema's form holds other digests for some unchanged records.
 * Rewrites the stored digest of each record `head` holds (`indexRecords` of
 * the head index) in that form, recording no change, and sets the mark.
 * Skipped when the head moved since `head` was read (`headId`): the next
 * save tries again. */
export function adoptDigestForm(
  db: DatabaseSync,
  head: ArchitectureIndex | null,
  headId: string | null,
  activeRevision: () => string | null,
): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (digestFormCurrent(db) || activeRevision() !== headId) {
      db.exec("ROLLBACK");
      return;
    }
    if (head) {
      const update = db.prepare(
        "UPDATE shared_record_ids SET hash = ? WHERE kind = ? AND key = ? AND hash IS NOT NULL",
      );
      for (const [kind, key, hash] of eachIndexRecord(head))
        if (kind === "entity" || kind === "link") update.run(hash, kind, key);
    }
    db.prepare(
      "INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run(digestFormMark, digestForm);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Records checkpoint `checkpoint` of snapshot `snapshot` as holding
 * `records` (`indexRecords`, which it takes): what it no longer holds is
 * recorded gone. */
export function commitIndexRecords(
  history: RecordedHistory,
  records: IndexRecords,
  checkpoint: string,
  snapshot: string,
  time: string,
) {
  commitIndexRecordStream(
    history,
    triples(records),
    checkpoint,
    snapshot,
    time,
  );
}
/** `commitIndexRecords` of records read once, a record at a time (a whole
 * index's, `eachIndexRecord`): none of them is held. */
export function commitIndexRecordStream(
  history: RecordedHistory,
  records: Iterable<IndexRecord>,
  checkpoint: string,
  snapshot: string,
  time: string,
) {
  // Its documents' paths are kept as they pass.
  const paths: string[] = [];
  function* values(): Generator<IndexRecord> {
    for (const record of records) {
      if (record[0] === "document") paths.push(record[1]);
      yield record;
    }
    yield ["checkpoint", checkpoint, snapshot];
  }
  commit(history, values(), checkpoint, true, time, true, true);
  markIndexRecords(history.db, snapshot, paths);
}

/** `commitIndexRecords` for a save that knows what it changes over the
 * snapshot `head` (`recordChanges` of the head's records, its documents by
 * path): only those records are written while the store holds `head`'s
 * records; otherwise every record `all()` gives is (as `commitIndexRecords`
 * writes them). The change recorded is the same. `paths` are the next
 * snapshot's documents in the order its records were made. */
export function commitIndexChanges(
  history: RecordedHistory,
  changes: { changed: IndexRecords; gone: readonly [string, string][] },
  head: string | null,
  all: () => Iterable<IndexRecord>,
  paths: readonly string[],
  checkpoint: string,
  snapshot: string,
  time: string,
) {
  const delta = head !== null && holdsRecordsOf(history.db, head);
  function* values(): Generator<readonly [string, string, string | null]> {
    if (delta) {
      yield* triples(changes.changed);
      for (const [kind, key] of changes.gone) yield [kind, key, null];
    } else yield* all();
    yield ["checkpoint", checkpoint, snapshot];
  }
  commit(history, values(), checkpoint, !delta, time, true, true);
  markIndexRecords(history.db, snapshot, paths);
}

/** The page cache of a commit's temporary tables (`commit`), in KiB: past
 * it they are read from their file. */
const commitCacheKiB = 16384;
/** A new record's ID in SQL: a version 4 UUID, as `randomUUID` writes it,
 * from SQLite's random source. */
const newId =
  "lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(random()&3),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))";
/** Writes `values` (kind, key and digest; a null digest is gone) over the
 * records the store holds and records what changed as one change. The
 * values are compared with the store's records in SQL, a page at a time,
 * and the change is written from there too: a commit of a whole design
 * holds none of its keys, rows or receipt here. */
function commit(
  history: RecordedHistory,
  values: Iterable<readonly [string, string, string | null]>,
  checkpoint: string | null,
  /** Whether every document, entity and link record not in `values` is
   * gone. */
  replace: boolean,
  time?: string,
  checkQuota = true,
  /** Whether the caller sets or clears the index records' mark once this
   * returns, in the same transaction (`markIndexRecords`): the triggers
   * that clear it on every row written are dropped while this writes. The
   * transaction holds the write lock, so no other writer sees them gone. */
  marks = false,
) {
  const db = history.db;
  if (!db.isTransaction) throw Error("Recorded changes require a transaction");
  // Its staging tables are the connection's own: one commit at a time.
  if (committing.has(db))
    throw Error("A recorded change is already being written");
  committing.add(db);
  try {
    // Cleared first: whatever stops this part way, a caller that goes on
    // with the transaction holds unmarked records, as any other write
    // leaves them. The caller marks them again once this returns.
    if (marks)
      db.prepare("DELETE FROM meta WHERE key = ?").run(indexRecordsMark);
    stageAndWrite(db, values, replace, marks);
    if (!db.prepare("SELECT 1 FROM temp.commit_changes LIMIT 1").get()) return;
    const sequence = Number(
      db
        .prepare(
          "SELECT coalesce(max(sequence),0)+1 AS n FROM recorded_changes",
        )
        .get()!.n,
    );
    if (!Number.isSafeInteger(sequence))
      throw Error("Recorded change sequence exhausted");
    const change: RecordedChange = {
      id: randomUUID(),
      sequence,
      origin: history.writer.origin,
      time: time ?? recordedNow(history),
      checkpoint,
      changes: [],
    };
    writeReceipt(db, change);
  } finally {
    committing.delete(db);
    if (staged.has(db))
      db.exec(
        "DELETE FROM temp.commit_values;DELETE FROM temp.commit_changes;",
      );
  }
  if (checkQuota) history.quota();
}
/** How many of a change's record changes one piece of its text holds: a
 * change is written a piece at a time, so a whole design's (a first save's)
 * is never held whole. */
export const receiptPiece = { changes: 4096 };
/** Writes `change` (its `changes` empty) with the changes staged in
 * `temp.commit_changes`, in record order, as JSON.stringify writes them
 * (each an ID and digests, which SQL and JSON.stringify write alike): its
 * row holds the first piece of the text, each part (1, 2, …) the next. */
function writeReceipt(db: DatabaseSync, change: RecordedChange) {
  const text = JSON.stringify(change);
  const head = text.slice(0, text.length - "[]}".length) + "[";
  const size = receiptPiece.changes;
  const count = Number(
    db.prepare("SELECT count(*) AS n FROM temp.commit_changes").get()!.n,
  );
  const pieces = Math.max(1, Math.ceil(count / size));
  // Each piece made in SQL from one page of the changes (after the record
  // `?`), so no change's text is held here.
  // The first piece from the first record (an empty ID included), each
  // later one from after the last record of the one before.
  const from = (first: boolean) => (first ? ">=" : ">");
  const items = (first: boolean) =>
    `(SELECT group_concat(json_object('record',record,'before',before,'after',after),',' ORDER BY record) FROM (SELECT record,before,after FROM temp.commit_changes WHERE record ${from(first)} :after ORDER BY record LIMIT :size))`;
  const piece = (first: boolean, done: boolean) =>
    `${first ? ":head" : "','"}||coalesce(${items(first)},'')${done ? "||']}'" : ""}`;
  const lastOf = (first: boolean) =>
    db.prepare(
      `SELECT record FROM temp.commit_changes WHERE record ${from(first)} ? ORDER BY record LIMIT 1 OFFSET ?`,
    );
  let after = "";
  for (let at = 0; at < pieces; at++) {
    const done = at === pieces - 1;
    if (at === 0)
      db.prepare(
        `INSERT INTO recorded_changes VALUES(:id,:sequence,${piece(true, done)},:count,(SELECT min(record) FROM temp.commit_changes),:parts)`,
      ).run({
        id: change.id,
        sequence: change.sequence,
        head,
        after,
        size,
        count,
        parts: pieces - 1,
      });
    else
      db.prepare(
        `INSERT INTO recorded_change_parts VALUES(:id,:part,${piece(false, done)})`,
      ).run({ id: change.id, part: at, after, size });
    if (!done) after = String(lastOf(at === 0).get(after, size - 1)!.record);
  }
}
/** Connections writing a recorded change now, and those whose staging
 * tables exist. */
const committing = new WeakSet<DatabaseSync>();
const staged = new WeakSet<DatabaseSync>();

/** `commit`'s writes: `values` staged, then compared with the store's
 * records and written over them, the changes left in `temp.commit_changes`. */
function stageAndWrite(
  db: DatabaseSync,
  values: Iterable<readonly [string, string, string | null]>,
  replace: boolean,
  marks: boolean,
) {
  // The commit's tables live in the connection's temporary database, rolled
  // back with the feature's transaction; its page cache is bounded, so a
  // whole design's records spill to its file. Keys stay in SQL: one holding
  // a NUL is not read back whole on some supported Node versions.
  db.exec(
    `PRAGMA temp.cache_size=-${commitCacheKiB};` +
      "CREATE TEMP TABLE IF NOT EXISTS commit_values(kind TEXT NOT NULL,key TEXT NOT NULL,hash TEXT,PRIMARY KEY(kind,key)) WITHOUT ROWID;" +
      // In record order, as the change lists them.
      "CREATE TEMP TABLE IF NOT EXISTS commit_changes(record TEXT PRIMARY KEY,kind TEXT,key TEXT,before TEXT,after TEXT,previous TEXT) WITHOUT ROWID;" +
      "DELETE FROM temp.commit_values;DELETE FROM temp.commit_changes;",
  );
  staged.add(db);
  // A key given twice counts once, its first. Staged a batch of values per
  // statement (its rows in order) once there are that many; the rest a row
  // at a time.
  const batch = 100;
  const one = db.prepare(
    "INSERT OR IGNORE INTO temp.commit_values VALUES(?,?,?)",
  );
  let many: ReturnType<DatabaseSync["prepare"]> | undefined;
  let pending: (string | null)[] = [];
  for (const [kind, key, hash] of values) {
    pending.push(kind, key, hash);
    if (pending.length === batch * 3) {
      many ??= db.prepare(
        "INSERT OR IGNORE INTO temp.commit_values VALUES" +
          Array<string>(batch).fill("(?,?,?)").join(","),
      );
      many.run(...pending);
      pending = [];
    }
  }
  for (let i = 0; i < pending.length; i += 3)
    one.run(pending[i]!, pending[i + 1]!, pending[i + 2] ?? null);
  // Whether any record could be gone: the store held a live index record
  // before this commit's writes. A first commit's never could.
  const held =
    replace &&
    !!db
      .prepare(
        "SELECT 1 FROM shared_record_ids WHERE kind IN ('document','entity','link') AND hash IS NOT NULL LIMIT 1",
      )
      .get();
  // The triggers are made again however this ends (a caller may go on with
  // the transaction after a refused write); if that fails, the mark stays
  // cleared and the error goes to the caller.
  try {
    if (marks) indexRecordTriggers(db, false);
    // Each value its record holds otherwise. One with no record, or whose
    // record is gone, is a new record: a gone one is its previous.
    // Made once (`MATERIALIZED`), then written in record order: the
    // change table, keyed by record, is appended to.
    db.exec(
      `WITH c AS MATERIALIZED (SELECT CASE WHEN s.hash IS NULL THEN ${newId} ELSE s.id END AS record,v.kind,v.key,s.hash AS before,v.hash AS after,CASE WHEN s.hash IS NULL THEN s.id END AS previous FROM temp.commit_values v LEFT JOIN shared_record_ids s ON s.kind=v.kind AND s.key=v.key WHERE s.hash IS NOT v.hash AND NOT (s.id IS NULL AND v.hash IS NULL)) INSERT INTO temp.commit_changes SELECT record,kind,key,before,after,previous FROM c ORDER BY record;` +
        "INSERT OR IGNORE INTO shared_record_lineage SELECT previous,kind,key,NULL FROM temp.commit_changes WHERE previous IS NOT NULL;" +
        "INSERT INTO shared_record_lineage SELECT record,kind,key,previous FROM temp.commit_changes WHERE previous IS NOT NULL;" +
        "INSERT INTO shared_record_ids SELECT kind,key,record,after FROM temp.commit_changes WHERE true ON CONFLICT(kind,key) DO UPDATE SET id=excluded.id,hash=excluded.hash;",
    );
    // Every value's record now holds its digest, so records the values no
    // longer hold are the store's live index records past the values' own.
    const live = (table: string) =>
      Number(
        db
          .prepare(
            `SELECT count(*) AS n FROM ${table} WHERE kind IN ('document','entity','link') AND hash IS NOT NULL`,
          )
          .get()!.n,
      );
    if (held && live("shared_record_ids") > live("temp.commit_values"))
      db.exec(
        "INSERT INTO temp.commit_changes SELECT id,NULL,NULL,hash,NULL,NULL FROM shared_record_ids s WHERE kind IN ('document','entity','link') AND hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM temp.commit_values v WHERE v.kind=s.kind AND v.key=s.key);" +
          "UPDATE shared_record_ids SET hash=NULL WHERE id IN (SELECT record FROM temp.commit_changes WHERE kind IS NULL);",
      );
  } finally {
    if (marks) indexRecordTriggers(db, true);
  }
}
