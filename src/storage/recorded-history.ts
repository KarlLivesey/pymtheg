// SPDX-License-Identifier: MIT
/** Additive shared identities and immutable change receipts. No archive migration or sync. */
import { randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { indexSchema, type ArchitectureIndex } from "../architecture/schema.js";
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
}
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
export function exportRecordedHistory(db: DatabaseSync) {
  if (
    !db
      .prepare("SELECT name FROM sqlite_master WHERE name='recorded_changes'")
      .get()
  )
    return {
      schema: "pymtheg.recorded-history/v1" as const,
      records: [] as SharedRecord[],
      changes: [] as RecordedChange[],
    };
  const records = recordedRecords(db);
  const changes = db
    .prepare("SELECT body FROM recorded_changes")
    .all()
    .map((row) => JSON.parse(String(row.body)) as RecordedChange)
    .sort(compareRecordedChanges);
  return { schema: "pymtheg.recorded-history/v1" as const, records, changes };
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
  commitIndexRecords(
    history,
    indexRecords(index),
    checkpoint,
    index.id,
    time,
    null,
  );
}

/** The records recorded history keeps of an index, flat: the kind, key
 * and digest of each in turn, one array of strings (cheap to pass between
 * threads). */
export type IndexRecords = string[];
/** One of them: kind, key and digest. */
export type IndexRecord = [string, string, string];
/** Each record of a flat array, in turn. */
function* triples(records: IndexRecords): Generator<IndexRecord> {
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
  const index = {
    documents: made.documents,
    entities: indexSchema.shape.entities.parse(made.entities),
    edges: indexSchema.shape.edges.parse(made.edges),
  };
  const records: IndexRecords = [];
  for (const d of index.documents) records.push("document", d.path, d.hash);
  const used = new Map<string, { large: string[]; digest: string }>();
  for (const entity of index.entities)
    records.push(
      "entity",
      JSON.stringify([entity.document, entity.id]),
      indexDigest(entity, used),
    );
  const duplicates = new Map<string, number>();
  for (const edge of index.edges) {
    const key = JSON.stringify([
      edge.document,
      edge.from,
      edge.to || edge.targetName,
      edge.kind,
    ]);
    const ordinal = duplicates.get(key) ?? 0;
    duplicates.set(key, ordinal + 1);
    records.push("link", JSON.stringify([key, ordinal]), digest(edge));
  }
  keptDigests = used;
  return records;
}

/** The index records this process last committed to a database, with the
 * mark that commit left in it (`recorded_index`): a random token, the
 * sequence of its recorded change and its checkpoint. While the database
 * holds that mark, the checkpoint a save makes follows that one, and no
 * later recorded change touches a document, entity or link record, its
 * rows of those kinds hold exactly these records. A commit by another
 * process of this release leaves another token; a writer of an older
 * release, which leaves the mark as it is, makes another checkpoint and
 * records the records it changes; `adoptDigestForm` removes the mark; a
 * commit rolled back leaves the mark before. Then the next commit compares
 * the index with every row, as before. */
const committedIndex = new WeakMap<
  DatabaseSync,
  { token: string; records: Map<string, IndexRecord> }
>();
const indexKinds = new Set(["document", "entity", "link"]);
const indexToken =
  "CREATE TABLE IF NOT EXISTS recorded_index (one INTEGER PRIMARY KEY CHECK (one = 1), token TEXT NOT NULL, sequence INTEGER NOT NULL, checkpoint TEXT NOT NULL)";

/** Whether a recorded change after `sequence` changed a document, entity
 * or link record. */
function indexChangedSince(db: DatabaseSync, sequence: number) {
  const kind = db.prepare(
    "SELECT kind FROM shared_record_ids WHERE id=? UNION ALL SELECT kind FROM shared_record_lineage WHERE id=?",
  );
  for (const row of db
    .prepare("SELECT body FROM recorded_changes WHERE sequence > ?")
    .iterate(sequence)) {
    const change = JSON.parse(String(row.body)) as RecordedChange;
    for (const { record } of change.changes) {
      const found = kind.get(record, record)?.kind;
      if (found === undefined || indexKinds.has(String(found))) return true;
    }
  }
  return false;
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
    // Rows changed outside `commitIndexRecords`: its next commit is full.
    db.exec(indexToken);
    db.exec("DELETE FROM recorded_index");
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
  /** The checkpoint `checkpoint` follows. */
  parent: string | null,
) {
  const db = history.db;
  db.exec(indexToken);
  const held = committedIndex.get(db),
    mark = db
      .prepare("SELECT token, sequence, checkpoint FROM recorded_index")
      .get();
  // The first record of each kind and key counts, as `commit` takes them.
  const next = new Map<string, IndexRecord>();
  for (const record of triples(records)) {
    const at = record[0] + "\0" + record[1];
    if (!next.has(at)) next.set(at, record);
  }
  const checkpointRecord: IndexRecord = ["checkpoint", checkpoint, snapshot];
  if (
    held &&
    mark?.token === held.token &&
    mark.checkpoint === parent &&
    !indexChangedSince(db, Number(mark.sequence))
  ) {
    const changed: IndexRecord[] = [];
    for (const [at, record] of next)
      if (held.records.get(at)?.[2] !== record[2]) changed.push(record);
    const gone: [string, string][] = [];
    for (const [at, [kind, key]] of held.records)
      if (!next.has(at)) gone.push([kind, key]);
    commit(history, [...changed, checkpointRecord], checkpoint, gone, time);
  } else
    commit(
      history,
      [...triples(records), checkpointRecord],
      checkpoint,
      true,
      time,
    );
  const token = randomUUID(),
    sequence = Number(
      db
        .prepare("SELECT coalesce(max(sequence),0) AS n FROM recorded_changes")
        .get()!.n,
    );
  db.prepare(
    "INSERT INTO recorded_index VALUES (1, ?, ?, ?) ON CONFLICT(one) DO UPDATE SET token=excluded.token, sequence=excluded.sequence, checkpoint=excluded.checkpoint",
  ).run(token, sequence, checkpoint);
  committedIndex.set(db, { token, records: next });
}

function commit(
  history: RecordedHistory,
  values: Iterable<readonly [string, string, string | null]>,
  checkpoint: string | null,
  /** True: every document, entity and link record not in `values` is
   * gone. Or the kind and key of each record known gone. */
  replace: boolean | readonly [string, string][],
  time?: string,
  checkQuota = true,
) {
  if (!history.db.isTransaction)
    throw Error("Recorded changes require a transaction");
  // Each value's record is looked up by its key: a change to one link reads
  // that link's row, not every record the design holds.
  const lookup = history.db.prepare(
    "SELECT * FROM shared_record_ids WHERE kind = ? AND key = ?",
  );
  const deltas: RecordedChange["changes"] = [];
  const retained = new Set<string>();
  const put = history.db.prepare(
    "INSERT INTO shared_record_ids VALUES(?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET id=excluded.id,hash=excluded.hash",
  );
  for (const [kind, key, hash] of values) {
    const token = JSON.stringify([kind, key]);
    if (retained.has(token)) continue;
    retained.add(token);
    const before = lookup.get(kind, key) as SharedRecord | undefined;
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
    const gone: SharedRecord[] = [];
    if (replace === true)
      for (const row of history.db
        .prepare(
          "SELECT * FROM shared_record_ids WHERE kind IN ('document','entity','link') AND hash IS NOT NULL",
        )
        .iterate()) {
        const record = row as unknown as SharedRecord;
        if (!retained.has(JSON.stringify([record.kind, record.key])))
          gone.push(record);
      }
    else
      for (const [kind, key] of replace) {
        const record = lookup.get(kind, key) as SharedRecord | undefined;
        if (record && record.hash !== null) gone.push(record);
      }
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
