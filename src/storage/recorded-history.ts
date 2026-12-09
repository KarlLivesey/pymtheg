// SPDX-License-Identifier: MIT
/** Additive shared identities and immutable change receipts. No archive migration or sync. */
import { randomUUID, createHash } from "node:crypto";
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
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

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
    CREATE TABLE IF NOT EXISTS recorded_changes(id TEXT PRIMARY KEY,sequence INTEGER NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recorded_changes_sequence ON recorded_changes(sequence);`);
  // Any write to the index records but a commit of them (which sets the
  // mark again after) clears the mark: so do writers that never knew of it.
  for (const [event, row] of [
    ["INSERT", "new.kind"],
    ["UPDATE", "old.kind IN ('document','entity','link') OR new.kind"],
    ["DELETE", "old.kind"],
  ] as const)
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS index_records_${event.toLowerCase()} AFTER ${event} ON shared_record_ids WHEN ${row} IN ('document','entity','link') BEGIN DELETE FROM meta WHERE key='${indexRecordsMark}'; END;`,
    );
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
const holdsRecordsOf = (db: DatabaseSync, snapshot: string) =>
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
  return db
    .prepare("SELECT body FROM recorded_changes")
    .all()
    .map((row) => JSON.parse(String(row.body)) as RecordedChange)
    .sort(compareRecordedChanges);
}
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

const indexKinds = new Set(["document", "entity", "link"]);
/** The store's document, entity and link records by kind and key (joined
 * by a NUL in JavaScript), read in one pass: a commit of a whole index compares with
 * these, instead of looking up each of its records. Read for that commit
 * only, so nothing of the design is held between saves. Each row is read
 * as an array and kept as its ID and digest. */
function indexRows(db: DatabaseSync) {
  const rows = new Map<string, [string, string | null]>();
  const select = db.prepare(
    "SELECT kind, key, id, hash FROM shared_record_ids WHERE kind IN ('document','entity','link')",
  );
  select.setReturnArrays(true);
  // Joined here, not in SQL: a NUL inside an SQL text value ends it on
  // some supported Node versions.
  for (const [kind, key, id, hash] of select.iterate() as Iterable<
    [string, string, string, string | null]
  >)
    rows.set(kind + "\0" + key, [id, hash]);
  return rows;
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
      for (const [kind, key, hash] of triples(indexRecords(head)))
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
  commit(history, values(), checkpoint, true, time);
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
  commit(history, values(), checkpoint, !delta, time);
  markIndexRecords(history.db, snapshot, paths);
}

function commit(
  history: RecordedHistory,
  values: Iterable<readonly [string, string, string | null]>,
  checkpoint: string | null,
  /** Whether every document, entity and link record not in `values` is
   * gone. */
  replace: boolean,
  time?: string,
  checkQuota = true,
) {
  if (!history.db.isTransaction)
    throw Error("Recorded changes require a transaction");
  // A few values' records are each looked up by key: a change to one link
  // reads that link's row, not every record the design holds. A whole
  // index's are read in one pass.
  const lookup = history.db.prepare(
    "SELECT * FROM shared_record_ids WHERE kind = ? AND key = ?",
  );
  const rows = replace ? indexRows(history.db) : undefined;
  const find = (kind: string, key: string): SharedRecord | undefined => {
    if (!rows || !indexKinds.has(kind))
      return lookup.get(kind, key) as SharedRecord | undefined;
    const row = rows.get(kind + "\0" + key);
    return row && { id: row[0], kind, key, hash: row[1] };
  };
  const deltas: RecordedChange["changes"] = [];
  const retained = new Set<string>();
  const put = history.db.prepare(
    "INSERT INTO shared_record_ids VALUES(?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET id=excluded.id,hash=excluded.hash",
  );
  for (const [kind, key, hash] of values) {
    const token = kind + "\0" + key;
    if (retained.has(token)) continue;
    retained.add(token);
    const before = find(kind, key);
    if (before?.hash === hash || (!before && hash === null)) continue;
    const id = before && before.hash !== null ? before.id : randomUUID();
    if (before && before.hash === null) {
      history.db
        .prepare(
          "INSERT OR IGNORE INTO shared_record_lineage VALUES(?,?,?,NULL)",
        )
        .run(before.id, kind, key);
      history.db
        .prepare("INSERT INTO shared_record_lineage VALUES(?,?,?,?)")
        .run(id, kind, key, before.id);
    }
    put.run(kind, key, id, hash);
    deltas.push({ record: id, before: before?.hash ?? null, after: hash });
  }
  if (replace) {
    // Records the index no longer holds. A record not in `values` was not
    // written above, so its row still holds its earlier state.
    const gone: { id: string; hash: string }[] = [];
    for (const [token, [id, hash]] of rows!)
      if (hash !== null && !retained.has(token)) gone.push({ id, hash });
    const clear = history.db.prepare(
      "UPDATE shared_record_ids SET hash=NULL WHERE id=?",
    );
    for (const record of gone) {
      clear.run(record.id);
      deltas.push({ record: record.id, before: record.hash, after: null });
    }
  }
  if (!deltas.length) return;
  const sequence = Number(
    history.db
      .prepare("SELECT coalesce(max(sequence),0)+1 AS n FROM recorded_changes")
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
    changes: deltas.sort((a, b) => compare(a.record, b.record)),
  };
  history.db
    .prepare("INSERT INTO recorded_changes VALUES(?,?,?)")
    .run(change.id, sequence, JSON.stringify(change));
  if (checkQuota) history.quota();
}
