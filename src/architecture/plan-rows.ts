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
import { beginImmediate } from "../storage/write-lock.js";
import type { DatabaseSync as Database } from "node:sqlite";
import { parseArchitectureJson } from "./json.js";
import { mayBePlan, planPathKey, planSchema, type PlanItem } from "./schema.js";

function hasRows(db: Database) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='plan_records'")
    .get();
}
function ensureTables(db: Database) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS plan_records (document TEXT NOT NULL, position INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, parent TEXT, location TEXT, body TEXT NOT NULL, PRIMARY KEY (document, position));" +
      "CREATE INDEX IF NOT EXISTS plan_records_id ON plan_records (id);" +
      "CREATE INDEX IF NOT EXISTS plan_records_parent ON plan_records (parent, document, position);" +
      "CREATE INDEX IF NOT EXISTS plan_records_location ON plan_records (location);" +
      "CREATE INDEX IF NOT EXISTS plan_records_kind ON plan_records (kind, id);" +
      "CREATE TABLE IF NOT EXISTS plan_record_links (document TEXT NOT NULL, position INTEGER NOT NULL, ordinal INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (document, position, ordinal));" +
      "CREATE INDEX IF NOT EXISTS plan_record_links_source ON plan_record_links (source);" +
      "CREATE INDEX IF NOT EXISTS plan_record_links_target ON plan_record_links (target);" +
      // Lookups scoped to one plan document (plan-records-read.ts) lead with
      // the document and the looked-up column, so a lookup reads its own
      // rows instead of walking the document in position order.
      "CREATE INDEX IF NOT EXISTS plan_records_doc_id ON plan_records (document, id, position);" +
      "CREATE INDEX IF NOT EXISTS plan_records_doc_parent ON plan_records (document, parent, position);" +
      "CREATE INDEX IF NOT EXISTS plan_records_doc_location ON plan_records (document, location, position);" +
      "CREATE INDEX IF NOT EXISTS plan_record_links_doc_target ON plan_record_links (document, target, kind, position, ordinal);" +
      "CREATE INDEX IF NOT EXISTS plan_records_title ON plan_records (title);" +
      // Each record's changes, one row per added, changed or removed record
      // in a checkpoint save (the body as saved; none when removed).
      "CREATE TABLE IF NOT EXISTS plan_record_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, checkpoint TEXT NOT NULL, document TEXT NOT NULL, id TEXT NOT NULL, change TEXT NOT NULL, body TEXT);" +
      "CREATE INDEX IF NOT EXISTS plan_record_history_id ON plan_record_history (id, seq);" +
      // What reading a plan document gave (`planFacts`).
      "CREATE TABLE IF NOT EXISTS plan_documents (document TEXT PRIMARY KEY, hash TEXT NOT NULL, rule TEXT NOT NULL, exact_numbers INTEGER NOT NULL);",
  );
  if (!hasExactColumn(db))
    db.exec("ALTER TABLE plan_records ADD COLUMN exact TEXT");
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

/** Whether SQLite's `json_each` reads `id` as it was stored: well-formed
 * UTF-16. One holding a lone surrogate is decoded otherwise there, so a
 * many-ID read looks it up alone, bound as a parameter. */
export const jsonReadable = (id: string) => !/\p{Cs}/u.test(id);

/** The snapshot of the active revision, which rows are keyed to. */
function activeSnapshot(db: Database): string | null {
  const row = db
    .prepare(
      "SELECT COALESCE(c.snapshot, m.value) AS snapshot FROM meta m LEFT JOIN checkpoints c ON c.id = m.value WHERE m.key = 'active'",
    )
    .get();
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

/** The rows reflect the active revision's plan documents, written under
 * this version's projection rule (`rowsRule`): rows an earlier version wrote
 * (a location stored as written, ".", not as its key) are read from the
 * documents until the next writable open rebuilds them. */
export function planRowsFresh(db: Database): boolean {
  if (!hasRows(db)) return false;
  const read = (key: string) =>
    db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  return (
    read("plan_rows") === (activeSnapshot(db) ?? "") &&
    read("plan_rows_rule") === rowsRule
  );
}

/** The projection rule the rows were written with; rows written under
 * another are rebuilt in full once. */
// "5": a plan whose schema value is spelled with an escape has rows.
const rowsRule = "5";

/** Beside the rows, what reading each plan document gave: the content hash
 * it was read at and how many numbers the index keeps as literals
 * (`$exactNumber`), so an index of a document of that hash need not read it
 * again (model-fragment.ts). A text gives the same facts whatever the rows
 * hold, so they are kept by hash alone, apart from the rows' rule: this
 * version writes them as it writes rows and fills any a document lacks
 * (`refreshPlanRows`); an older one leaves them, and a document it changes
 * no longer matches its facts' hash. */
export const factsRule = "1";

/** The planning records of one document, or none when it is not a plan
 * that parses: the same rule as the index (`indexPlan`). */
export function planItemsOf(text: string): PlanItem[] {
  return planItemForms(text).items;
}

/** `planItemsOf`, with each record as the index reads it
 * (`parseArchitectureJson`) when that differs: a number JavaScript cannot
 * hold exactly (a decimal, an integer past 2^53) kept as its literal. */
function planItemForms(text: string): {
  items: PlanItem[];
  exact: PlanItem[] | null;
  /** How many numbers the index keeps as literals; null when the text is
   * not a plan that parses. */
  exactNumbers: number | null;
} {
  const none = { items: [], exact: null, exactNumbers: null };
  if (!mayBePlan(text)) return none;
  let raw: unknown, read: ReturnType<typeof parseArchitectureJson>;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
    read = parseArchitectureJson(text);
  } catch {
    return none;
  }
  const plan = planSchema.safeParse(raw),
    exact = planSchema.safeParse(read.value);
  if (!plan.success || !exact.success) return none;
  return {
    items: plan.data.items,
    exact: read.exactNumbers ? exact.data.items : null,
    exactNumbers: read.exactNumbers,
  };
}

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
  if (!incremental)
    db.exec("DELETE FROM plan_records; DELETE FROM plan_record_links;");
  const before = incremental
    ? documentHashes(db, meta("plan_rows"))
    : new Map<string, string>();
  const record = db.prepare(
    "INSERT INTO plan_records (document, position, id, kind, title, parent, location, body, exact) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const link = db.prepare(
    "INSERT INTO plan_record_links (document, position, ordinal, source, kind, target) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const bodies = db.prepare(
    "SELECT position, id, body, exact FROM plan_records WHERE document = ? ORDER BY position",
  );
  const addHistory = db.prepare(
    "INSERT INTO plan_record_history (checkpoint, document, id, change, body) VALUES (?, ?, ?, ?, ?)",
  );
  // History starts where the rows were already current: a full rebuild
  // (rows of an older store) records nothing.
  const recording = checkpoint !== undefined && incremental;
  const known = db.prepare(
    "INSERT INTO plan_documents VALUES (?, ?, ?, ?) ON CONFLICT (document) DO UPDATE SET hash = excluded.hash, rule = excluded.rule, exact_numbers = excluded.exact_numbers",
  );
  const forget = db.prepare("DELETE FROM plan_documents WHERE document = ?");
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
    if (exactNumbers === null) forget.run(path);
    else known.run(path, now.get(path)!, factsRule, exactNumbers);
    // What the rows hold for the document now, by position: both bodies.
    const rows = bodies.all(path);
    const held = new Map(
      rows.map((r) => [
        Number(r.position),
        JSON.stringify([String(r.body), r.exact ?? null]),
      ]),
    );
    if (recording)
      recordChanges(
        rows.map((r) => ({ id: String(r.id), body: String(r.body) })),
        items.map((item) => ({ id: item.id, body: JSON.stringify(item) })),
        (id, change, body) =>
          addHistory.run(checkpoint, path, id, change, body),
      );
    items.forEach((item, position) => {
      const body = JSON.stringify(item);
      const exactText = exact ? JSON.stringify(exact[position]) : body;
      const exactBody = exactText === body ? null : exactText;
      const old = held.get(position);
      held.delete(position);
      if (old === JSON.stringify([body, exactBody])) return;
      if (old !== undefined) {
        removeRecord.run(path, position);
        removeLinks.run(path, position);
      }
      // Optional hierarchy and intended location (passed-through fields):
      // indexed so children and the records planned in a folder or file page.
      const extra = item as { parent?: unknown; location?: unknown };
      const location = (extra.location ?? {}) as { path?: unknown };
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
      );
      item.links.forEach((l, ordinal) =>
        link.run(path, position, ordinal, "plan:" + item.id, l.kind, l.target),
      );
    });
    // Records past the document's new end.
    for (const position of held.keys()) {
      removeRecord.run(path, position);
      removeLinks.run(path, position);
    }
  }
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
      db.exec("ROLLBACK");
      throw error;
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
    db.exec("ROLLBACK");
    throw error;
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
      "SELECT source, kind, target FROM plan_record_links WHERE target LIKE 'plan:%' ORDER BY document, position, ordinal",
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

/** The plan documents of the rows' revision whose facts (`factsRule`) are
 * missing or were read at another content: those the rows hold records of. */
function documentsLackingFacts(db: Database): string[] {
  return db
    .prepare(
      `SELECT DISTINCT r.document FROM plan_records AS r JOIN documents AS d ON d.revision = ? AND d.path = r.document LEFT JOIN plan_documents AS f ON f.document = r.document WHERE f.hash IS NOT d.hash OR f.rule IS NOT ?`,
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
    for (const path of lacking) {
      const { exactNumbers } = planItemForms(text(path));
      if (exactNumbers !== null)
        known.run(path, hashes.get(path)!, factsRule, exactNumbers);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
