// SPDX-License-Identifier: MIT
/** Planning records as rows: one row per record and one per planned
 * connection, for the plan documents (`pymtheg.plan/v1`) of the active
 * revision, so readers page and look records up from the store instead of
 * parsing whole plan documents.
 *
 * Stage 1 of moving records out of one JSON document: the documents are
 * still authoritative and the rows are their projection. `meta.plan_rows`
 * names the snapshot the rows reflect; a writable open, a checkpoint save
 * and a history import bring them up to date (which also fills them for a
 * store made before rows existed), and `planRowsFresh` lets a reader fall
 * back to the documents when they are behind (a read-only store opened
 * before any refresh). */
import { unpackText } from "../storage/packed-text.js";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import { architectureLimits } from "./limits.js";
import type {
  DatabaseSync as Database,
  SQLInputValue,
  StatementSync,
} from "node:sqlite";
import { planPathKey, type PlanItem } from "./schema.js";
import { planItemForms, planItemsOf } from "./plan-text.js";
import { planVisits } from "./model-documents.js";
import {
  namedRevisions,
  planListing,
  planSearchListing,
  type PlanListing,
} from "./plan-entity.js";
import { factIssues, walkedForWork, type FactKind } from "./work-facts.js";

function hasRows(db: Database) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='plan_records'")
    .get();
}
/** The rows' lookup indexes, by name. */
const rowIndexes: [name: string, on: string][] = [
  ["plan_records_id", "plan_records (id)"],
  ["plan_records_parent", "plan_records (parent, document, position)"],
  ["plan_records_location", "plan_records (location)"],
  ["plan_records_kind", "plan_records (kind, id)"],
  ["plan_record_links_source", "plan_record_links (source)"],
  ["plan_record_links_target", "plan_record_links (target)"],
  // Lookups scoped to one plan document (plan-records-read.ts) lead with
  // the document and the looked-up column, so a lookup reads its own
  // rows instead of walking the document in position order.
  ["plan_records_doc_id", "plan_records (document, id, position)"],
  ["plan_records_doc_parent", "plan_records (document, parent, position)"],
  ["plan_records_doc_location", "plan_records (document, location, position)"],
  [
    "plan_record_links_doc_target",
    "plan_record_links (document, target, kind, position, ordinal)",
  ],
  ["plan_records_title", "plan_records (title)"],
  // The few records that name a revision or hold a location, found
  // without reading every row (their columns follow the body).
  [
    "plan_records_naming",
    "plan_records (names_revision) WHERE names_revision = 1",
  ],
  ["plan_records_located", "plan_records (located) WHERE located = 1"],
];
const createRowIndexes = () =>
  rowIndexes
    .map(([name, on]) => `CREATE INDEX IF NOT EXISTS ${name} ON ${on};`)
    .join("");
function ensureTables(db: Database) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS plan_records (document TEXT NOT NULL, position INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, parent TEXT, location TEXT, body TEXT NOT NULL, PRIMARY KEY (document, position));" +
      "CREATE TABLE IF NOT EXISTS plan_record_links (document TEXT NOT NULL, position INTEGER NOT NULL, ordinal INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (document, position, ordinal));" +
      // Each record's changes, one row per added, changed or removed record
      // in a checkpoint save (the body as saved; none when removed).
      "CREATE TABLE IF NOT EXISTS plan_record_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, checkpoint TEXT NOT NULL, document TEXT NOT NULL, id TEXT NOT NULL, change TEXT NOT NULL, body TEXT);" +
      "CREATE INDEX IF NOT EXISTS plan_record_history_id ON plan_record_history (id, seq);" +
      // What reading a plan document gave (`planFacts`).
      "CREATE TABLE IF NOT EXISTS plan_documents (document TEXT PRIMARY KEY, hash TEXT NOT NULL, rule TEXT NOT NULL, exact_numbers INTEGER NOT NULL);" +
      visitsTable +
      workTable,
  );
  if (!hasExactColumn(db))
    db.exec("ALTER TABLE plan_records ADD COLUMN exact TEXT");
  if (!hasSearchColumns(db))
    db.exec(
      "ALTER TABLE plan_records ADD COLUMN search_pre TEXT; ALTER TABLE plan_records ADD COLUMN search_post TEXT",
    );
  if (!hasFactColumns(db))
    db.exec(
      "ALTER TABLE plan_records ADD COLUMN status; ALTER TABLE plan_records ADD COLUMN requires; ALTER TABLE plan_records ADD COLUMN owner",
    );
  if (!hasWorkColumns(db))
    db.exec(
      "ALTER TABLE plan_records ADD COLUMN work_facts TEXT; ALTER TABLE plan_records ADD COLUMN names_revision INTEGER; ALTER TABLE plan_records ADD COLUMN located INTEGER",
    );
  // After the columns: some indexes are on them.
  db.exec(createRowIndexes());
}
/** What reads of every record take from each without its body, written
 * from the record as the index reads it: `work_facts`, its ID, kind,
 * status and planning fields as its listing has them (`WorkFacts`, which
 * the open-work walk reads); `names_revision`, whether it names an earlier revision
 * (`namedRevisions`); `located`, whether its body holds a location
 * (`json_extract(body, '$.location') IS NOT NULL`). Rows of rule 8 or
 * later have them. */
const hasWorkColumns = (db: Database) =>
  db
    .prepare("SELECT 1 FROM pragma_table_info('plan_records') WHERE name = ?")
    .get("located") !== undefined;
/** A record's `work_facts`: its ID, and its listing's kind, status and
 * planning fields. Kept as JSON, which holds any ID as it is (a column
 * would store a lone surrogate otherwise). */
export type WorkFacts = { id: string } & Pick<
  PlanListing,
  "kind" | "status" | "planning"
>;
/** Each record's `status`, `requires` and `owner` as `json_extract` reads
 * them from the body the index reads, written so a reader of a record's
 * facts need not extract them from its body. Rows of rule 7 or later have
 * them. */
const hasFactColumns = (db: Database) =>
  db
    .prepare("SELECT 1 FROM pragma_table_info('plan_records') WHERE name = ?")
    .get("owner") !== undefined;
/** SQL over `plan_records` as `table` for a record's `owner` as
 * `json_extract` reads it from its body: the `owner` column while the rows
 * are of this version's rule (written so, `factsOf` in `writeRows`), which
 * the same statement reads, so no body is parsed; else from the body.
 * Asked when the statement is prepared: the store's columns are then known. */
export const ownerSql = (db: Database, table: string) =>
  hasFactColumns(db) &&
  db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'meta'").get()
    ? `CASE WHEN (SELECT value FROM meta WHERE key = 'plan_rows_rule') = '${rowsRule}' THEN ${table}.owner ELSE json_extract(${table}.body, '$.owner') END`
    : `json_extract(${table}.body, '$.owner')`;
/** Each record's text as the record browser matches a query against it
 * (service-architecture-records.ts): the lower-cased text before its shown
 * status and after it, which a query's SQL reads without parsing the
 * record (plan-entities.ts `searchRows`). */
const hasSearchColumns = (db: Database) =>
  db
    .prepare("SELECT 1 FROM pragma_table_info('plan_records') WHERE name = ?")
    .get("search_pre") !== undefined;
/** A record's search columns from its search listing (`planSearchListing`
 * of the body the index reads), as the browser lower-cases
 * `${name} ${key} ${summary} ${status} ${searchText}`: the status is the
 * request's (a code item's comes from its code), so it is left out, and
 * each side keeps the space beside it. Text holding a lone surrogate, which
 * SQLite stores otherwise than JavaScript holds it, keeps none: such a
 * record's document is matched by reading its records. */
export function searchColumns(listing: {
  name: string;
  key: string;
  summary: string;
  searchText?: string | undefined;
}): [string, string] | [null, null] {
  const pre =
    `${listing.name} ${listing.key} ${listing.summary} `.toLowerCase();
  const post = ` ${listing.searchText ?? ""}`.toLowerCase();
  return /\p{Cs}/u.test(pre + post) ? [null, null] : [pre, post];
}
/** Each record's body as the index reads it (`parseArchitectureJson`: a
 * number JavaScript cannot hold exactly kept as its literal), where that
 * differs from `body`. */
const hasExactColumn = (db: Database) =>
  db
    .prepare("SELECT 1 FROM pragma_table_info('plan_records') WHERE name = ?")
    .get("exact") !== undefined;
/** A record's body as the index reads it, in SQL over `plan_records` as
 * `table`. */
export const exactBody = (table: string) =>
  `COALESCE(${table}.exact, ${table}.body)`;

// Driven by the IDs asked, each found by its index (`CROSS JOIN`).
export const planRowsById = (db: Database) =>
  db.prepare(
    `SELECT plan_records.id, document, position, ${exactBody("plan_records")} AS body FROM (SELECT DISTINCT value FROM json_each(?)) AS asked CROSS JOIN plan_records ON plan_records.id = asked.value ORDER BY document, position`,
  );

/** Whether SQLite's `json_each` reads `id` as it was stored: well-formed
 * UTF-16. One holding a lone surrogate is decoded otherwise there, so a
 * many-ID read looks it up alone, bound as a parameter. */
export const jsonReadable = (id: string) => !/\p{Cs}/u.test(id);

const activeSnapshotSql =
  "SELECT COALESCE(c.snapshot, m.value) AS snapshot FROM meta m LEFT JOIN checkpoints c ON c.id = m.value WHERE m.key = 'active'";
/** The snapshot of the active revision, which rows are keyed to. */
function activeSnapshot(
  db: Database,
  statement = db.prepare(activeSnapshotSql),
): string | null {
  const row = statement.get();
  return typeof row?.snapshot === "string" ? row.snapshot : null;
}

/** Every row index this version expects exists (a store made by an earlier
 * version gets the missing ones on its next writable open). */
export function planRowIndexesCurrent(db: Database): boolean {
  return (
    !!db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'plan_record_history_id'",
      )
      .get() &&
    hasExactColumn(db) &&
    hasSearchColumns(db) &&
    hasFactColumns(db) &&
    hasWorkColumns(db) &&
    hasPlanFacts(db)
  );
}

/** The store keeps plan documents' facts (`plan_documents`): an earlier
 * version's store, opened only to read, may not. */
export const hasPlanFacts = (db: Database): boolean =>
  !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plan_documents'",
    )
    .get();

/** `planRowsFresh`'s queries, prepared once per connection. */
const freshQueries = new WeakMap<
  Database,
  { rows: StatementSync; meta?: StatementSync; active?: StatementSync }
>();
/** The rows reflect the active revision's plan documents, written under
 * this version's projection rule (`rowsRule`): rows an earlier version wrote
 * (a location stored as written, ".", not as its key) are read from the
 * documents until the next writable open rebuilds them. */
export function planRowsFresh(db: Database): boolean {
  // Asked for each batch a status pass reads (plan-status.ts).
  let queries = freshQueries.get(db);
  if (!queries)
    freshQueries.set(
      db,
      (queries = {
        rows: db.prepare(
          "SELECT 1 FROM sqlite_master WHERE name='plan_records'",
        ),
      }),
    );
  if (!queries.rows.get()) return false;
  queries.meta ??= db.prepare("SELECT value FROM meta WHERE key = ?");
  queries.active ??= db.prepare(activeSnapshotSql);
  const { meta, active } = queries;
  const read = (key: string) => meta.get(key)?.value;
  return (
    read("plan_rows") === (activeSnapshot(db, active) ?? "") &&
    read("plan_rows_rule") === rowsRule
  );
}

/** `read` given whether the rows are fresh (`planRowsFresh`), decided in
 * the same read transaction as its queries (the caller's, when one is
 * open): a writer of another rule cannot commit between the decision and
 * the read, so columns this rule keeps are read only while they hold. */
export function readFresh<T>(db: Database, read: (fresh: boolean) => T): T {
  if (db.isTransaction) return read(planRowsFresh(db));
  db.exec("BEGIN");
  try {
    return read(planRowsFresh(db));
  } finally {
    if (db.isTransaction) db.exec("COMMIT");
  }
}

/** The projection rule the rows were written with; rows written under
 * another are rebuilt in full once. */
// "5": a plan whose schema value is spelled with an escape has rows.
// "6": a record without `links` takes its default, so its plan has rows.
// "7": each record keeps its search text (`searchColumns`), its status, what
// it requires and its owner (`hasFactColumns`).
// "8": each record keeps what reads of every record take from it
// (`hasWorkColumns`).
const rowsRule = "8";

/** Beside the rows, what reading each plan document gave: the content hash
 * it was read at and how many numbers the index keeps as literals
 * (`$exactNumber`), so an index of a document of that hash need not read it
 * again (model-fragment.ts). A text gives the same facts whatever the rows
 * hold, so they are kept by hash alone, apart from the rows' rule: this
 * version writes them as it writes rows and fills any a document lacks
 * (`refreshPlanRows`); an older one leaves them, and a document it changes
 * no longer matches its facts' hash. */
// "2": each document's index visits are kept beside its facts
// (`plan_visits`).
// "3": each document's work summary too (`plan_work`).
export const factsRule = "3";

/** The index visits a plan document's records cost, as the index counts
 * them (`planVisits`), from the form the index reads (exact numbers kept). */
export const documentVisits = (
  items: readonly PlanItem[],
  exact: readonly PlanItem[] | null,
) => (exact ?? items).reduce((visits, item) => visits + planVisits(item), 0);

/** Each plan document's index visits (`documentVisits`) under the hash of
 * the text they come from: beside `plan_documents` rather than in it, as an
 * earlier version writes that table's four columns by position. Made by
 * any write of them, as a store with current rows need not run
 * `ensureTables`. */
const visitsTable =
  "CREATE TABLE IF NOT EXISTS plan_visits (document TEXT PRIMARY KEY, hash TEXT NOT NULL, visits INTEGER NOT NULL);";

/** Keeps a document's visits, in the caller's write transaction. */
const visitsKeeper = (db: Database) => {
  db.exec(visitsTable);
  return db.prepare(
    "INSERT INTO plan_visits VALUES (?, ?, ?) ON CONFLICT (document) DO UPDATE SET hash = excluded.hash, visits = excluded.visits",
  );
};

/** What the open-work walk (work.ts) finds in a plan document, as far as
 * each record's own facts decide it (work-facts.ts): the issues of each
 * such kind, with the position of the first record giving one, and the
 * positions of the records whose issues need more (`walkedForWork`), which
 * the walk reads. */
export interface WorkSummary {
  kinds: { kind: FactKind; count: number; first: number }[];
  walk: number[];
}
/** `WorkSummary` of a document's records, read as the index reads them
 * (exact numbers kept), as their rows' work facts are. */
export function documentWork(
  items: readonly PlanItem[],
  exact: readonly PlanItem[] | null,
  path: string,
): WorkSummary {
  const kinds = new Map<FactKind, { count: number; first: number }>();
  const walk: number[] = [];
  (exact ?? items).forEach((item, position) => {
    const facts = planListing(item, path, position);
    const record = {
      kind: facts.kind,
      status: facts.status,
      planning: facts.planning!,
    };
    if (walkedForWork(record)) walk.push(position);
    else
      for (const kind of factIssues(record)) {
        const found = kinds.get(kind);
        if (found) found.count++;
        else kinds.set(kind, { count: 1, first: position });
      }
  });
  return {
    kinds: [...kinds].map(([kind, { count, first }]) => ({
      kind,
      count,
      first,
    })),
    walk,
  };
}
/** Each plan document's work summary under the hash of the text it comes
 * from, beside `plan_documents` as `plan_visits` is. */
const workTable =
  "CREATE TABLE IF NOT EXISTS plan_work (document TEXT PRIMARY KEY, hash TEXT NOT NULL, summary TEXT NOT NULL);";
/** Keeps a document's work summary, in the caller's write transaction. */
const workKeeper = (db: Database) => {
  db.exec(workTable);
  return db.prepare(
    "INSERT INTO plan_work VALUES (?, ?, ?) ON CONFLICT (document) DO UPDATE SET hash = excluded.hash, summary = excluded.summary",
  );
};

export { planItemsOf };

/** The rows brought to revision `snapshot`, whose documents are `now` (path
 * to content hash) and read with `text`, in the caller's transaction.
 * Rows of the current rule start from the revision they reflect, so only
 * documents whose content changed are read, and in those only the records
 * that changed are rewritten; rows of another rule are rebuilt. */
function applyPlanRows(
  db: Database,
  snapshot: string,
  now: ReadonlyMap<string, string | undefined>,
  text: (path: string) => string,
  existed: boolean,
  /** The checkpoint being saved, whose record changes are recorded. */
  checkpoint?: string,
): void {
  const meta = (key: string) =>
    db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  const setMeta = db.prepare(
    "INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  );
  const incremental = existed && meta("plan_rows_rule") === rowsRule;
  // A full rebuild starts from nothing: the facts too, which an earlier
  // version may have left for documents it removed.
  if (!incremental)
    db.exec(
      visitsTable +
        workTable +
        "DELETE FROM plan_records; DELETE FROM plan_record_links; DELETE FROM plan_documents; DELETE FROM plan_visits; DELETE FROM plan_work;",
    );
  // Rows written into empty tables (a rebuild, a first load) are written
  // without their lookup indexes, each built once from them at the end (a
  // sort) rather than kept up row by row; all in the caller's transaction.
  const bulk =
    !db.prepare("SELECT 1 FROM plan_records LIMIT 1").get() &&
    !db.prepare("SELECT 1 FROM plan_record_links LIMIT 1").get();
  if (bulk)
    db.exec(
      rowIndexes.map(([name]) => `DROP INDEX IF EXISTS ${name};`).join(""),
    );
  const before = incremental
    ? documentHashes(db, meta("plan_rows"))
    : new Map<string, string>();
  const record = db.prepare(
    "INSERT INTO plan_records (document, position, id, kind, title, parent, location, body, exact, search_pre, search_post, status, requires, owner, work_facts, names_revision, located) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  // A record's `status`, `requires` and `owner` as SQLite's `json_extract`
  // reads them from `text`, the body the index reads (`exactBody`), so a
  // reader extracting them gets the same: from `item` (`text` read) where
  // the two read them alike (each a string or absent, with no `\u` escape
  // in the text), else by SQLite.
  const extracted = db.prepare(
    "SELECT json_extract(?1, '$.status') AS status, json_extract(?1, '$.requires') AS requires, json_extract(?1, '$.owner') AS owner",
  );
  const factsOf = (item: PlanItem, text: string): SQLInputValue[] => {
    const values: unknown[] = [item.status, item.requires, item.owner];
    if (
      !text.includes("\\u") &&
      values.every((v) => v === undefined || typeof v === "string")
    )
      return values.map((v) => v ?? null);
    const r = extracted.get(text)!;
    return [r.status ?? null, r.requires ?? null, r.owner ?? null];
  };
  const link = db.prepare(
    "INSERT INTO plan_record_links (document, position, ordinal, source, kind, target) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const bodies = db.prepare(
    "SELECT position, id, body, exact FROM plan_records WHERE document = ? ORDER BY position",
  );
  const addHistory = db.prepare(
    "INSERT INTO plan_record_history (checkpoint, document, id, change, body) VALUES (?, ?, ?, ?, pym_pack(?))",
  );
  // Every record of a document as added, in its order, from its rows.
  const addedHistory = db.prepare(
    "INSERT INTO plan_record_history (checkpoint, document, id, change, body) SELECT ?1, document, id, 'added', pym_pack(body) FROM plan_records WHERE document = ?2 ORDER BY position",
  );
  // History starts where the rows were already current: a full rebuild
  // (rows of an older store) records nothing.
  const recording = checkpoint !== undefined && incremental;
  const known = db.prepare(
    "INSERT INTO plan_documents VALUES (?, ?, ?, ?) ON CONFLICT (document) DO UPDATE SET hash = excluded.hash, rule = excluded.rule, exact_numbers = excluded.exact_numbers",
  );
  const forget = db.prepare("DELETE FROM plan_documents WHERE document = ?");
  const keepVisits = visitsKeeper(db);
  const forgetVisits = db.prepare("DELETE FROM plan_visits WHERE document = ?");
  const keepWork = workKeeper(db);
  const forgetWork = db.prepare("DELETE FROM plan_work WHERE document = ?");
  const removeRecord = db.prepare(
    "DELETE FROM plan_records WHERE document = ? AND position = ?",
  );
  const removeLinks = db.prepare(
    "DELETE FROM plan_record_links WHERE document = ? AND position = ?",
  );
  for (const path of new Set([...before.keys(), ...now.keys()])) {
    if (!path.toLowerCase().endsWith(".json")) continue;
    if (now.has(path) && before.get(path) === now.get(path)) continue;
    const { items, exact, exactNumbers } = now.has(path)
      ? planItemForms(text(path))
      : { items: [], exact: null, exactNumbers: null };
    if (exactNumbers === null) {
      forget.run(path);
      forgetVisits.run(path);
      forgetWork.run(path);
    } else {
      known.run(path, now.get(path)!, factsRule, exactNumbers);
      keepVisits.run(path, now.get(path)!, documentVisits(items, exact));
      keepWork.run(
        path,
        now.get(path)!,
        JSON.stringify(documentWork(items, exact, path)),
      );
    }
    // What the rows hold for the document now, by position: both bodies.
    const rows = bodies.all(path);
    const held = new Map(
      rows.map((r) => [
        Number(r.position),
        JSON.stringify([String(r.body), r.exact ?? null]),
      ]),
    );
    const itemBodies = items.map((item) => JSON.stringify(item));
    // A document with no rows before has every record added, as its rows
    // now hold them: recorded from those rows once written (below).
    if (recording && rows.length)
      recordChanges(
        rows.map((r) => ({ id: String(r.id), body: String(r.body) })),
        items.map((item, position) => ({
          id: item.id,
          body: itemBodies[position]!,
        })),
        (id, change, body) =>
          addHistory.run(checkpoint, path, id, change, body),
      );
    items.forEach((item, position) => {
      const body = itemBodies[position]!;
      const exactText = exact ? JSON.stringify(exact[position]) : body;
      const exactBody = exactText === body ? null : exactText;
      const old = held.get(position);
      held.delete(position);
      if (old !== undefined && old === JSON.stringify([body, exactBody]))
        return;
      if (old !== undefined) {
        removeRecord.run(path, position);
        removeLinks.run(path, position);
      }
      // Optional hierarchy and intended location (passed-through fields):
      // indexed so children and the records planned in a folder or file page.
      const extra = item as { parent?: unknown; location?: unknown };
      const location = (extra.location ?? {}) as { path?: unknown };
      // The record as the index reads it: its exact body where that differs.
      const read =
        exactBody === null ? item : (JSON.parse(exactBody) as PlanItem);
      const listing = planSearchListing(read, path, position);
      const work: WorkFacts = {
        id: read.id,
        kind: listing.kind,
        status: listing.status,
        planning: listing.planning,
      };
      record.run(
        path,
        position,
        item.id,
        item.kind,
        item.title,
        typeof extra.parent === "string" ? extra.parent : null,
        typeof location.path === "string" ? planPathKey(location.path) : null,
        body,
        exactBody,
        // As a reader lists the record: from the body the index reads.
        ...searchColumns(listing),
        ...factsOf(read, exactText),
        JSON.stringify(work),
        namedRevisions(listing).length ? 1 : 0,
        extra.location !== undefined && extra.location !== null ? 1 : 0,
      );
      item.links.forEach((l, ordinal) =>
        link.run(path, position, ordinal, "plan:" + item.id, l.kind, l.target),
      );
    });
    if (recording && !rows.length) addedHistory.run(checkpoint, path);
    // Records past the document's new end.
    for (const position of held.keys()) {
      removeRecord.run(path, position);
      removeLinks.run(path, position);
    }
  }
  if (bulk) db.exec(createRowIndexes());
  setMeta.run("plan_rows", snapshot);
  setMeta.run("plan_rows_rule", rowsRule);
}

/** One document's record changes, by record ID (a record moved to another
 * position is unchanged); a repeated ID is matched by its occurrence. */
function recordChanges(
  before: readonly { id: string; body: string }[],
  after: readonly { id: string; body: string }[],
  add: (id: string, change: string, body: string | null) => void,
) {
  const keyed = (records: readonly { id: string; body: string }[]) => {
    const seen = new Map<string, number>();
    return new Map(
      records.map((r) => {
        const n = seen.get(r.id) ?? 0;
        seen.set(r.id, n + 1);
        return [r.id + "#" + n, r] as const;
      }),
    );
  };
  const old = keyed(before);
  for (const [key, record] of keyed(after)) {
    const was = old.get(key);
    old.delete(key);
    if (!was) add(record.id, "added", record.body);
    else if (was.body !== record.body) add(record.id, "changed", record.body);
  }
  for (const record of old.values()) add(record.id, "removed", null);
}

/** Each document's content hash in revision snapshot `revision`. */
function documentHashes(db: Database, revision: unknown) {
  return new Map<string, string>(
    typeof revision === "string" && revision
      ? db
          .prepare("SELECT path, hash FROM documents WHERE revision = ?")
          .all(revision)
          .map((r): [string, string] => [String(r.path), String(r.hash)])
      : [],
  );
}

/** Brings the rows up to the active revision's plan documents when they are
 * behind it (a store saved by an earlier version, or a read-only open
 * before any write). `documents` reads one document of the active
 * revision. */
export function refreshPlanRows(
  db: Database,
  documents: { paths: () => string[]; text: (path: string) => string },
): void {
  // Tables made just now are empty whatever `meta` says.
  const existed = hasRows(db);
  // Missing tables or indexes are made in their own committed transaction:
  // under `takeWriteLock` an unused transaction is rolled back, which would
  // undo them when the rows turn out to be current.
  if (!existed || !planRowIndexesCurrent(db)) {
    beginImmediate(db);
    try {
      ensureTables(db);
      db.exec("COMMIT");
    } catch (error) {
      throw rolledBack(db, error);
    }
  }
  if (existed && planRowsFresh(db)) {
    fillPlanFacts(db, documents.text);
    return;
  }
  const snapshot = activeSnapshot(db) ?? "";
  beginImmediate(db);
  try {
    const current = documentHashes(db, snapshot);
    const now = new Map(
      snapshot
        ? documents.paths().map((path) => [path, current.get(path)])
        : [],
    );
    applyPlanRows(db, snapshot, now, documents.text, existed);
    db.exec("COMMIT");
  } catch (error) {
    throw rolledBack(db, error);
  }
}

/** The rows written by a checkpoint save, in its transaction: revision
 * snapshot `snapshot` holds `documents` (their texts in hand, hashed by
 * `hashOf`), so the rows are current as the checkpoint commits. */
export function writePlanRowsInSave(
  db: Database,
  snapshot: string,
  documents: readonly { path: string; text: string }[],
  hashOf: (path: string) => string,
  checkpoint: string,
): void {
  const existed = hasRows(db);
  ensureTables(db);
  // A document's text is read only when its rows change.
  const byPath = new Map(documents.map((d) => [d.path, d]));
  applyPlanRows(
    db,
    snapshot,
    new Map(documents.map((d) => [d.path, hashOf(d.path)])),
    (path) => byPath.get(path)?.text ?? "",
    existed,
    checkpoint,
  );
}

// Reads: one record or one page; callers check `planRowsFresh` first.

const toItem = (row: Record<string, unknown>) =>
  JSON.parse(String(row.body)) as PlanItem;

/** A record by ID (`R1`), first by document and position. */
export function planRecord(db: Database, id: string): PlanItem | null {
  const row = db
    .prepare(
      "SELECT body FROM plan_records WHERE id = ? ORDER BY document, position LIMIT 1",
    )
    .get(id);
  return row ? toItem(row) : null;
}

/** One page of records in document and position order, optionally of one kind. */
export function planRecordsPage(
  db: Database,
  page: { kind?: string; offset: number; limit: number },
): { total: number; items: PlanItem[] } {
  const where = page.kind ? "WHERE kind = ?" : "";
  const args = page.kind ? [page.kind] : [];
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM plan_records ${where}`).get(...args)
      ?.n ?? 0,
  );
  const items = db
    .prepare(
      `SELECT body FROM plan_records ${where} ORDER BY document, position LIMIT ? OFFSET ?`,
    )
    .all(...args, page.limit, page.offset)
    .map(toItem);
  return { total, items };
}

/** One page of a record's children (`parent` is `plan:R1`), or of the
 * records with no parent (`parent` null), in document and position order. */
export function childRecords(
  db: Database,
  parent: string | null,
  offset: number,
  limit: number,
): { total: number; items: PlanItem[] } {
  const where = parent === null ? "parent IS NULL" : "parent = ?";
  const args = parent === null ? [] : [parent];
  const total = Number(
    db
      .prepare(`SELECT COUNT(*) AS n FROM plan_records WHERE ${where}`)
      .get(...args)?.n ?? 0,
  );
  const items = db
    .prepare(
      `SELECT body FROM plan_records WHERE ${where} ORDER BY document, position LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset)
    .map(toItem);
  return { total, items };
}

/** One page of the records planned at a project path or under a folder
 * (`location.path` equal to `path`, or starting with `path/`). */
export function recordsAtPath(
  db: Database,
  path: string,
  offset: number,
  limit: number,
): { total: number; items: PlanItem[] } {
  const prefix = path.replace(/\/+$/, "") + "/";
  const where = "location = ? OR (location >= ? AND location < ?)";
  const args = [path, prefix, prefix + "\uffff"];
  const total = Number(
    db
      .prepare(`SELECT COUNT(*) AS n FROM plan_records WHERE ${where}`)
      .get(...args)?.n ?? 0,
  );
  const items = db
    .prepare(
      `SELECT body FROM plan_records WHERE ${where} ORDER BY location, document, position LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset)
    .map(toItem);
  return { total, items };
}

/** One page of the planned connections into a record (`plan:R1`). */
export function connectionsInto(
  db: Database,
  target: string,
  offset: number,
  limit: number,
): { total: number; items: { source: string; kind: string }[] } {
  const total = Number(
    db
      .prepare("SELECT COUNT(*) AS n FROM plan_record_links WHERE target = ?")
      .get(target)?.n ?? 0,
  );
  const items = db
    .prepare(
      "SELECT source, kind FROM plan_record_links WHERE target = ? ORDER BY document, position, ordinal LIMIT ? OFFSET ?",
    )
    .all(target, limit, offset)
    .map((r) => ({ source: String(r.source), kind: String(r.kind) }));
  return { total, items };
}

/** Every planned connection between records, one at a time. */
export function* plannedConnections(
  db: Database,
): Generator<{ source: string; kind: string; target: string }> {
  for (const r of db
    .prepare(
      "SELECT source, kind, target FROM plan_record_links WHERE substr(target, 1, 5) = 'plan:' ORDER BY document, position, ordinal",
    )
    .iterate())
    yield {
      source: String(r.source),
      kind: String(r.kind),
      target: String(r.target),
    };
}

/** One page of a record's changes (`R1`), newest first, each with the
 * checkpoint that saved it. */
export function recordHistory(
  db: Database,
  id: string,
  offset: number,
  limit: number,
): {
  total: number;
  items: {
    checkpoint: string;
    label: string;
    created: string;
    document: string;
    change: string;
  }[];
} {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
      .get()
  )
    return { total: 0, items: [] };
  const total = Number(
    db
      .prepare("SELECT COUNT(*) AS n FROM plan_record_history WHERE id = ?")
      .get(id)?.n ?? 0,
  );
  const items = db
    .prepare(
      "SELECT h.checkpoint, c.label, c.created, h.document, h.change FROM plan_record_history h LEFT JOIN checkpoints c ON c.id = h.checkpoint WHERE h.id = ? ORDER BY h.seq DESC LIMIT ? OFFSET ?",
    )
    .all(id, limit, offset)
    .map((r) => ({
      checkpoint: String(r.checkpoint),
      label: String(r.label ?? ""),
      created: String(r.created ?? ""),
      document: String(r.document),
      change: String(r.change),
    }));
  return { total, items };
}

/** The statuses a record was given after a saved revision and the one it had
 * then, as this checkout's own history tells them. */
function statusesSince(db: Database, revision: string | null) {
  const upTo =
    revision !== null &&
    !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
      .get() &&
    db
      .prepare(
        "SELECT MAX(h.seq) AS seq FROM plan_record_history AS h JOIN checkpoints AS c ON c.id = h.checkpoint WHERE c.rowid <= (SELECT rowid FROM checkpoints WHERE id = ?)",
      )
      .get(revision)?.seq;
  if (typeof upTo !== "number") return undefined;
  const statusIn = (body: unknown) =>
    body === undefined || body === null
      ? undefined
      : (
          JSON.parse(unpackText(body, architectureLimits.documentBytes)) as {
            status?: unknown;
          }
        ).status;
  const since = db.prepare(
    "SELECT body FROM plan_record_history WHERE id = ? AND seq > ? ORDER BY seq",
  );
  const last = db.prepare(
    "SELECT body FROM plan_record_history WHERE id = ? AND seq <= ? ORDER BY seq DESC LIMIT 1",
  );
  return {
    since: (id: string) =>
      since.all(id, upTo).map(({ body }) => statusIn(body)),
    then: (id: string) => statusIn(last.get(id, upTo)?.body),
  };
}
/** Whether a record's status is another than it was at a saved revision;
 * undefined where the history does not tell (it began later, or the plan came
 * with a clone). */
export function statusChangedSince(db: Database, revision: string | null) {
  const history = statusesSince(db, revision);
  return (r: { id: string; status: string }): boolean | undefined => {
    if (!history) return undefined;
    if (!history.since(r.id).length) return false;
    const then = history.then(r.id);
    return then === undefined ? undefined : then !== r.status;
  };
}
/** Whether someone here gave a record another status after a saved revision,
 * be it that it has the old one again. */
export function statusTouchedSince(
  db: Database,
  revision: string | null,
  id: string,
): boolean {
  const history = statusesSince(db, revision);
  const then = history?.then(id);
  return (
    then !== undefined &&
    history!.since(id).some((status) => status !== undefined && status !== then)
  );
}

/** The plan documents of the rows' revision whose facts (`factsRule`) are
 * missing or were read at another content: those the rows hold records of. */
function documentsLackingFacts(db: Database): string[] {
  // The revision's documents (a few, by key), each holding a row looked up
  // by its document (`plan_records_doc_id`): no read of every row.
  return db
    .prepare(
      `SELECT d.path AS document FROM documents AS d LEFT JOIN plan_documents AS f ON f.document = d.path WHERE d.revision = ? AND EXISTS (SELECT 1 FROM plan_records AS r WHERE r.document = d.path) AND (f.hash IS NOT d.hash OR f.rule IS NOT ?)`,
    )
    .all(activeSnapshot(db) ?? "", factsRule)
    .map((r) => String(r.document));
}

/** Every plan document of the rows' revision has its facts. */
export function planFactsCurrent(db: Database): boolean {
  return (
    !hasRows(db) || !planRowsFresh(db) || !documentsLackingFacts(db).length
  );
}

/** Reads, once, each plan document of the rows' revision whose facts are
 * missing or stale (an older version changed it, or wrote the rows), and
 * keeps its facts; the rows themselves are left as they are. */
function fillPlanFacts(db: Database, text: (path: string) => string) {
  const lacking = documentsLackingFacts(db);
  if (!lacking.length) return;
  const hashes = documentHashes(db, activeSnapshot(db));
  beginImmediate(db);
  try {
    const known = db.prepare(
      "INSERT INTO plan_documents VALUES (?, ?, ?, ?) ON CONFLICT (document) DO UPDATE SET hash = excluded.hash, rule = excluded.rule, exact_numbers = excluded.exact_numbers",
    );
    const keepVisits = visitsKeeper(db);
    const keepWork = workKeeper(db);
    for (const path of lacking) {
      const { items, exact, exactNumbers } = planItemForms(text(path));
      if (exactNumbers === null) continue;
      known.run(path, hashes.get(path)!, factsRule, exactNumbers);
      keepVisits.run(path, hashes.get(path)!, documentVisits(items, exact));
      keepWork.run(
        path,
        hashes.get(path)!,
        JSON.stringify(documentWork(items, exact, path)),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    throw rolledBack(db, error);
  }
}
