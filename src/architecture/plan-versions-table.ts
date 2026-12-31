// SPDX-License-Identifier: MIT
/** Plan versions and their entries in the planning database.
 *
 * Two tables, created on the first plan-version write and absent (read as
 * empty) before it: `plan_versions` (one row per version, in start order)
 * and `plan_version_entries` (one row per item in a version). Nothing here
 * holds every version or entry: reads are pages or cursors, and a write
 * touches the rows it changes, in one transaction with one recorded change
 * per version it touches, so there is no count limit. */
import { beforeDesignCommit } from "./design-look.js";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import { createHash, type Hash } from "node:crypto";
import type { DatabaseSync as Database, StatementSync } from "node:sqlite";
import {
  recordChange,
  type RecordedHistory,
} from "../storage/recorded-history.js";
import { chunks } from "./view.js";
import { activeRevisionId } from "./store-records.js";
import { ensureCodeLinkIndex } from "./plan-code.js";
import { jsonReadable } from "./plan-rows.js";
import type { ArchitectureStore } from "./store.js";
import type { ProgressContext } from "./plan-progress.js";
import {
  entriesDigest,
  entryDigest,
  PlanVersionError,
  type ItemLink,
  type PlanVersion,
  type PlanVersionEntry,
} from "./plan-versions.js";

/** Connections that have seen the tables committed (never dropped after). */
const withTables = new WeakSet<Database>();
export function hasPlanVersionTables(db: Database): boolean {
  if (withTables.has(db)) return true;
  const found = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='plan_version_entries'")
    .get();
  // Inside a transaction the tables may be its own, not yet committed.
  if (found && !db.isTransaction) withTables.add(db);
  return found;
}

export function ensurePlanVersionTables(db: Database) {
  ensureCodeLinkIndex(db);
  db.exec(
    "CREATE TABLE IF NOT EXISTS plan_versions (ordinal INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL, started_from TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS plan_version_entries (version TEXT NOT NULL, item TEXT NOT NULL, position INTEGER NOT NULL, grp TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, baseline TEXT, links TEXT, PRIMARY KEY (version, item));" +
      "CREATE INDEX IF NOT EXISTS plan_version_entries_order ON plan_version_entries (version, position);" +
      "CREATE INDEX IF NOT EXISTS plan_version_entries_item ON plan_version_entries (item);",
  );
}

type Row = Record<string, unknown>;
const toVersion = (r: Row): PlanVersion => ({
  id: String(r.id),
  title: String(r.title),
  note: String(r.note),
  status: r.status === "finished" ? "finished" : "open",
  startedFrom: String(r.started_from),
});
/** Where a finished entry keeps `endedAs`: under this key of its baseline, in
 * the table and in the version's files. Releases up to 0.9.14 refuse a design
 * with a field they do not know, and one person's upgrade must not lock out
 * the others; a baseline they read, leave alone in a finished entry, and write
 * back. Its other keys are link IDs, which are UUIDs. */
const endedKey = "status";
const storedBaseline = ({ baseline, endedAs }: PlanVersionEntry) =>
  baseline || endedAs !== undefined
    ? JSON.stringify({
        ...baseline,
        ...(endedAs === undefined ? {} : { [endedKey]: endedAs }),
      })
    : null;
/** An entry from its row's columns, in `entryColumns` order. */
function entryOf(
  item: unknown,
  group: unknown,
  state: unknown,
  reason: unknown,
  baseline: unknown,
  links: unknown,
): PlanVersionEntry {
  const entry: PlanVersionEntry = {
    item: String(item),
    group: String(group),
    state: String(state) as PlanVersionEntry["state"],
  };
  if (typeof reason === "string" && reason) entry.reason = reason;
  if (typeof baseline === "string") {
    const { [endedKey]: endedAs, ...held } = JSON.parse(baseline) as Record<
      string,
      string
    >;
    if (Object.keys(held).length || endedAs === undefined)
      entry.baseline = held;
    if (endedAs !== undefined) entry.endedAs = endedAs;
  }
  if (typeof links === "string") entry.links = JSON.parse(links) as string[];
  return entry;
}
const entryColumns = "item, grp, state, reason, baseline, links";
export const toEntry = (r: Row): PlanVersionEntry =>
  entryOf(r.item, r.grp, r.state, r.reason, r.baseline, r.links);

// Reads: each returns one row or one page; an absent table reads as empty.

export function versionCount(db: Database): number {
  if (!hasPlanVersionTables(db)) return 0;
  return Number(
    db.prepare("SELECT COUNT(*) AS n FROM plan_versions").get()?.n ?? 0,
  );
}
/** Newest first, with each version's entry count. */
export function versionsPage(db: Database, offset: number, limit: number) {
  if (!hasPlanVersionTables(db)) return [];
  return db
    .prepare(
      "SELECT v.*, (SELECT COUNT(*) FROM plan_version_entries e WHERE e.version = v.id) AS items FROM plan_versions v ORDER BY v.ordinal DESC LIMIT ? OFFSET ?",
    )
    .all(limit, offset)
    .map((r) => ({ ...toVersion(r), items: Number(r.items) }));
}
export function openVersion(db: Database): PlanVersion | null {
  if (!hasPlanVersionTables(db)) return null;
  const row = db
    .prepare("SELECT * FROM plan_versions WHERE status = 'open'")
    .get();
  return row ? toVersion(row) : null;
}
/** What the open version has put away: it settles nothing meanwhile. */
export function putAway(db: Database): ReadonlySet<string> {
  const open = openVersion(db);
  if (!open) return new Set();
  const rows = db
    .prepare(
      "SELECT item FROM plan_version_entries WHERE version = ? AND state IN ('dropped', 'disabled')",
    )
    .all(open.id);
  return new Set(rows.map(({ item }) => String(item)));
}
/** The records (`plan:R1`) that the open version dropped. */
export function droppedNow(db: Database): string[] {
  const open = openVersion(db);
  if (!open) return [];
  return db
    .prepare(
      "SELECT item FROM plan_version_entries WHERE version = ? AND state = 'dropped' ORDER BY position",
    )
    .all(open.id)
    .map(({ item }) => "plan:" + String(item));
}
/** The named version, else the open one, else the latest. */
export function chooseVersion(db: Database, id?: string): PlanVersion | null {
  if (!hasPlanVersionTables(db)) return null;
  const row = id
    ? db.prepare("SELECT * FROM plan_versions WHERE id = ?").get(id)
    : (db.prepare("SELECT * FROM plan_versions WHERE status = 'open'").get() ??
      db
        .prepare("SELECT * FROM plan_versions ORDER BY ordinal DESC LIMIT 1")
        .get());
  return row ? toVersion(row) : null;
}
/** The plan revision a finished version ended on: the one the next version
 * started from, since finishing starts it. Null for the open version. */
export function shapeRevision(db: Database, version: string): string | null {
  if (!hasPlanVersionTables(db)) return null;
  const row = db
    .prepare(
      "SELECT n.started_from AS revision FROM plan_versions v JOIN plan_versions n ON n.ordinal > v.ordinal WHERE v.id = ? AND v.status = 'finished' ORDER BY n.ordinal LIMIT 1",
    )
    .get(version);
  return typeof row?.revision === "string" ? row.revision : null;
}
/** Entry states that settle an entry without its satisfiers or parts
 * (plan-progress.ts `basis`). */
export const settledEntry: ReadonlySet<string> = new Set([
  "dropped",
  "carried",
  "disabled",
  "built",
  "accepted",
]);
/** The entries of some items in a version, read together. */
export function entriesOf(
  db: Database,
  version: string,
  items: readonly string[],
): Map<string, PlanVersionEntry> {
  return new Map(
    rowsOf(
      db,
      "SELECT e.* FROM json_each(?) AS j CROSS JOIN plan_version_entries AS e ON e.version = ? AND e.item = j.value",
      "SELECT * FROM plan_version_entries WHERE item = ? AND version = ?",
      items,
      version,
    ).map(([item, row]) => [item, toEntry(row)]),
  );
}
export interface VersionEnd {
  state: string;
  version: string;
  endedAs?: string | undefined;
}
/** How the last finished version each item was in ended for it. */
export function lastEnds(
  db: Database,
  items: readonly string[],
): Map<string, VersionEnd> {
  const ended =
    "JOIN plan_versions AS v ON v.id = e.version WHERE v.status = 'finished' AND e.state <> 'carried'";
  return new Map(
    rowsOf(
      db,
      `SELECT e.* FROM json_each(?) AS j CROSS JOIN plan_version_entries AS e ON e.item = j.value ${ended} ORDER BY v.ordinal`,
      `SELECT e.* FROM plan_version_entries AS e ${ended} AND e.item = ? ORDER BY v.ordinal`,
      items,
    ).map(([item, row]) => [
      item,
      {
        version: String(row.version),
        ...(({ state, endedAs }) => ({ state, endedAs }))(toEntry(row)),
      },
    ]),
  );
}
/** The rows of `items`, read together; an ID `json_each` would read otherwise
 * (`jsonReadable`) by itself, with `one`. */
function rowsOf(
  db: Database,
  together: string,
  one: string,
  items: readonly string[],
  ...args: string[]
): [string, Row][] {
  if (!items.length || !hasPlanVersionTables(db)) return [];
  const readable = items.filter(jsonReadable);
  return [
    ...db
      .prepare(together)
      .all(JSON.stringify(readable), ...args)
      .map((row): [string, Row] => [String(row.item), row]),
    ...items
      .filter((item) => !jsonReadable(item))
      .flatMap((item) =>
        db
          .prepare(one)
          .all(item, ...args)
          .map((row): [string, Row] => [item, row]),
      ),
  ];
}
const entryStatements = new WeakMap<Database, StatementSync>();
/** One item's entry in a version, if it is in it. */
export function versionEntry(
  db: Database,
  version: string,
  item: string,
): PlanVersionEntry | undefined {
  if (!hasPlanVersionTables(db)) return undefined;
  // Asked once per item of a version (status, drift): prepared once.
  let statement = entryStatements.get(db);
  if (!statement)
    entryStatements.set(
      db,
      (statement = db.prepare(
        "SELECT * FROM plan_version_entries WHERE version = ? AND item = ?",
      )),
    );
  const row = statement.get(version, item);
  return row ? toEntry(row) : undefined;
}
/** Keep records outside the version in their original order. Ask about
 * a bounded batch of candidates at a time, all in one read snapshot. */
export function* outsideVersion<T extends { id: string }>(
  db: Database,
  version: string,
  records: Iterable<T>,
): Generator<T> {
  if (!hasPlanVersionTables(db)) {
    yield* records;
    return;
  }
  const matches = db.prepare(
    "SELECT item FROM plan_version_entries WHERE version = ? AND item IN (SELECT value FROM json_each(?))",
  );
  const own = !db.isTransaction;
  if (own) db.exec("BEGIN");
  try {
    for (const batch of chunks(records)) {
      const ids = batch
        .filter((r) => r.id.startsWith("plan:"))
        .map((r) => r.id.slice(5));
      const members = new Set(
        matches
          .all(version, JSON.stringify(ids))
          .map((r) => "plan:" + String(r.item)),
      );
      for (const r of batch) if (!members.has(r.id)) yield r;
    }
  } finally {
    if (own) db.exec("COMMIT");
  }
}

/** A key for reusing a build order within the same plan revision. Unlike
 * the finish guard, this covers the stored code baselines too. Stream the
 * raw columns in version order and stop early on versions too large to
 * keep. A null key only disables reuse. */
export function versionOrderKey(db: Database, version: string): string | null {
  const rows = db.prepare(
    `SELECT json_array(${entryColumns}) FROM plan_version_entries WHERE version = ? ORDER BY position`,
  );
  rows.setReturnArrays(true);
  const hash = createHash("sha256");
  let count = 0;
  let size = 0;
  for (const [entry] of rows.iterate(version) as Iterable<[string]>) {
    size += entry.length;
    if (++count > 20_000 || size > 4 * 1024 * 1024) return null;
    hash.update(entry);
  }
  return hash.digest("hex");
}

/** A version's entries in plan order, one row at a time. */
export function* versionEntries(
  db: Database,
  version: string,
): Generator<PlanVersionEntry> {
  if (!hasPlanVersionTables(db)) return;
  // Each row as an array of the entry's columns alone.
  const rows = db.prepare(
    `SELECT ${entryColumns} FROM plan_version_entries WHERE version = ? ORDER BY position`,
  );
  rows.setReturnArrays(true);
  for (const row of rows.iterate(version) as Iterable<unknown[]>)
    yield entryOf(row[0], row[1], row[2], row[3], row[4], row[5]);
}
/** The items of a version in its order; of `items` alone, where given. */
export function* itemsInVersion(
  db: Database,
  version: string,
  items?: readonly string[],
): Generator<string> {
  if (!hasPlanVersionTables(db)) return;
  const rows = db.prepare(
    `SELECT item FROM plan_version_entries WHERE version = ?${items ? " AND item IN (SELECT value FROM json_each(?))" : ""} ORDER BY position`,
  );
  const asked = items ? [JSON.stringify(items)] : [];
  for (const { item } of rows.iterate(version, ...asked)) yield String(item);
}
/** The versions an item was in, oldest first: one page and the total.
 * `items` are its ID and the IDs it had before (a finished version keeps
 * the ID the record had then). */
export function itemHistory(
  db: Database,
  items: readonly string[],
  /** Or the last page of them. */
  offset: number | "newest",
  limit: number,
) {
  if (!hasPlanVersionTables(db)) return { total: 0, rows: [] };
  const ids = JSON.stringify(items);
  const total = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM plan_version_entries WHERE item IN (SELECT value FROM json_each(?))",
      )
      .get(ids)?.n ?? 0,
  );
  const rows = db
    .prepare(
      "SELECT e.*, v.id AS vid, v.title AS vtitle, v.status AS vstatus FROM plan_version_entries e JOIN plan_versions v ON v.id = e.version WHERE e.item IN (SELECT value FROM json_each(?)) ORDER BY v.ordinal LIMIT ? OFFSET ?",
    )
    .all(ids, limit, offset === "newest" ? Math.max(0, total - limit) : offset)
    .map((r) => ({
      version: String(r.vid),
      title: String(r.vtitle),
      status: String(r.vstatus),
      entry: toEntry(r),
    }));
  return { total, rows };
}

// Writes: one transaction each. Every version a write touches gets one
// recorded change (as code links do per link): the version row and a hash
// of the entry rows written, so recorded history grows with versions and
// writes, not with entries.

/** Where a version change is written: a writable store's database and its
 * recorded history. */
export interface VersionTarget {
  db: Database;
  recorded: RecordedHistory;
}

interface Write extends VersionTarget {
  /** Hash of the entry rows written, per touched version. */
  touched: Map<string, Hash>;
  /** The entry writes' statements, prepared once for the write. */
  entries?: EntryWrites;
}
/** `putEntry`'s statements, and each version's next free position as the
 * write counts it (read once from the table, then counted here). */
interface EntryWrites {
  position: StatementSync;
  last: StatementSync;
  put: StatementSync;
  next: Map<string, number>;
}
const entryWrites = (w: Write): EntryWrites =>
  (w.entries ??= {
    position: w.db.prepare(
      "SELECT position FROM plan_version_entries WHERE version = ? AND item = ?",
    ),
    last: w.db.prepare(
      "SELECT COALESCE(MAX(position), -1) + 1 AS p FROM plan_version_entries WHERE version = ?",
    ),
    put: w.db.prepare(
      "INSERT INTO plan_version_entries (version, item, position, grp, state, reason, baseline, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (version, item) DO UPDATE SET grp = excluded.grp, state = excluded.state, reason = excluded.reason, baseline = excluded.baseline, links = excluded.links",
    ),
    next: new Map(),
  });

/** One change in its own transaction. */
function write<T>(store: ArchitectureStore, change: (w: Write) => T): T {
  if (store.readOnly || !store.recorded)
    throw new PlanVersionError(
      "invalid-input",
      "The planning store is open read-only.",
    );
  beginImmediate(store.db);
  try {
    const result = writeIn({ db: store.db, recorded: store.recorded }, change);
    beforeDesignCommit(store.db);
    store.db.exec("COMMIT");
    return result;
  } catch (error) {
    throw rolledBack(store.db, error);
  }
}
/** One change inside the caller's transaction, with its recorded changes. */
function writeIn<T>(target: VersionTarget, change: (w: Write) => T): T {
  const { db, recorded } = target;
  ensurePlanVersionTables(db);
  const w: Write = { db, recorded, touched: new Map() };
  const result = change(w);
  for (const [id, hash] of w.touched) {
    const row = db.prepare("SELECT * FROM plan_versions WHERE id = ?").get(id);
    recordChange(
      recorded,
      "plan-version",
      id,
      { version: row ? toVersion(row) : null, entries: hash.digest("hex") },
      activeRevisionId(db),
    );
  }
  return result;
}
function touch(w: Write, version: string, row?: unknown) {
  const hash = w.touched.get(version) ?? createHash("sha256");
  if (row !== undefined) hash.update(JSON.stringify(row) + "\n");
  w.touched.set(version, hash);
}
function putEntry(w: Write, version: string, entry: PlanVersionEntry) {
  const writes = entryWrites(w);
  const held = writes.position.get(version, entry.item)?.position;
  let position: number;
  if (held !== undefined) position = Number(held);
  else {
    // After the version's last entry: read once, then counted.
    position =
      writes.next.get(version) ?? Number(writes.last.get(version)?.p ?? 0);
    writes.next.set(version, position + 1);
  }
  writes.put.run(
    version,
    entry.item,
    position,
    entry.group,
    entry.state,
    entry.reason ?? null,
    storedBaseline(entry),
    entry.links ? JSON.stringify(entry.links) : null,
  );
  touch(w, version, entry);
}

function insertVersion(
  w: Write,
  input: { id: string; title?: string; note?: string; startedFrom: string },
) {
  const db = w.db;
  const open = db
    .prepare("SELECT id FROM plan_versions WHERE status = 'open'")
    .get();
  if (open)
    throw new PlanVersionError(
      "version-open",
      `Version ${String(open.id)} is still open. Finish it first; finishing starts the next version.`,
    );
  if (db.prepare("SELECT 1 FROM plan_versions WHERE id = ?").get(input.id))
    throw new PlanVersionError(
      "version-exists",
      `A version called ${input.id} already exists. Choose another name.`,
    );
  const version: PlanVersion = {
    id: input.id,
    title: input.title ?? "",
    note: input.note ?? "",
    status: "open",
    startedFrom: input.startedFrom,
  };
  db.prepare(
    "INSERT INTO plan_versions (id, title, note, status, started_from) VALUES (?, ?, ?, 'open', ?)",
  ).run(version.id, version.title, version.note, version.startedFrom);
  touch(w, version.id);
  return version;
}

function requireOpen(db: Database): PlanVersion {
  const row = db
    .prepare("SELECT * FROM plan_versions WHERE status = 'open'")
    .get();
  if (!row)
    throw new PlanVersionError(
      "no-open-version",
      "No plan version is open. Start one first.",
    );
  return toVersion(row);
}

/** Plans items into `version` (inside a write). A new item's group
 * defaults to the one it had in its latest earlier version, and its current
 * code links are its baseline: they count towards built only once they
 * change. An item already in the version keeps the baseline it entered with
 * (planning it again, as an edit of the record does, is not new work); a
 * dropped or carried one is planned again, and a group given moves it. */
type LinksOf = (item: string) => readonly ItemLink[];
function planInto(
  w: Write,
  version: string,
  items: Planned,
  linksOf: (item: string) => readonly ItemLink[],
) {
  const latestGroup = w.db.prepare(
    "SELECT e.grp FROM plan_version_entries e JOIN plan_versions v ON v.id = e.version WHERE e.item = ? ORDER BY (e.version = ?) DESC, v.ordinal DESC LIMIT 1",
  );
  const existing = w.db.prepare(
    "SELECT * FROM plan_version_entries WHERE version = ? AND item = ?",
  );
  for (const { item, group, expectedEntry } of items) {
    const row = existing.get(version, item);
    // The entry as the caller showed it; null: not in the version.
    if (
      expectedEntry !== undefined &&
      (row ? entryDigest(toEntry(row)) : null) !== expectedEntry
    )
      throw new PlanVersionError(
        "entry-changed",
        `${item} ${row ? "changed in" : "is no longer in"} version ${version} since it was shown; nothing was changed. Read the version again and retry.`,
        [item],
      );
    if (row) {
      const entry = toEntry(row);
      if (entry.state === "dropped" || entry.state === "carried") {
        entry.state = "planned";
        delete entry.reason;
      }
      putEntry(w, version, { ...entry, group: group ?? entry.group });
      continue;
    }
    const baseline = Object.fromEntries(
      linksOf(item).map((l) => [l.id, l.fingerprint]),
    );
    putEntry(w, version, {
      item,
      group:
        group ??
        (latestGroup.get(item, version)?.grp as string | undefined) ??
        "",
      state: "planned",
      ...(Object.keys(baseline).length ? { baseline } : {}),
    });
  }
}

type Planned = readonly {
  item: string;
  group?: string | undefined;
  /** `entryDigest` of the entry as shown, or null when it was not in the
   * version: planning is refused when that changed since. */
  expectedEntry?: string | null | undefined;
}[];
type VersionInput = {
  id: string;
  title?: string;
  note?: string;
  startedFrom: string;
};
const start =
  (input: VersionInput, items: Planned, linksOf: LinksOf) => (w: Write) => {
    const version = insertVersion(w, input);
    planInto(w, version.id, items, linksOf);
    return version;
  };
const plan = (items: Planned, linksOf: LinksOf) => (w: Write) => {
  const open = requireOpen(w.db);
  planInto(w, open.id, items, linksOf);
  return open;
};

/** `alsoIn`: the caller's own writes in the same transaction (the code
 * links of the records planned). */
export function startVersion(
  store: ArchitectureStore,
  input: VersionInput,
  items: Planned,
  linksOf: LinksOf,
  alsoIn: (target: VersionTarget) => void = () => {},
): PlanVersion {
  return write(store, (w) => {
    const version = start(input, items, linksOf)(w);
    alsoIn(w);
    return version;
  });
}
export function planItems(
  store: ArchitectureStore,
  items: Planned,
  linksOf: LinksOf,
  alsoIn: (target: VersionTarget) => void = () => {},
): PlanVersion {
  return write(store, (w) => {
    const version = plan(items, linksOf)(w);
    alsoIn(w);
    return version;
  });
}
/** `startVersion` and `planItems` inside the caller's transaction (the
 * checkpoint that saves the records they plan). */
export function startVersionIn(
  target: VersionTarget,
  input: VersionInput,
  items: Planned,
  linksOf: LinksOf,
): PlanVersion {
  return writeIn(target, start(input, items, linksOf));
}
/** Renames a record in the entries of every version not yet finished,
 * inside the caller's transaction. A finished version keeps the ID it was
 * finished with, as its frozen shape has it; the record lists its earlier
 * IDs (`previousIds`), which connect it to those entries. */
export function renameItemIn(target: VersionTarget, from: string, to: string) {
  writeIn(target, (w) => {
    for (const row of w.db
      .prepare(
        "SELECT e.* FROM plan_version_entries e JOIN plan_versions v ON v.id = e.version WHERE e.item = ? AND v.status <> 'finished'",
      )
      .all(from)) {
      w.db
        .prepare(
          "UPDATE plan_version_entries SET item = ? WHERE version = ? AND item = ?",
        )
        .run(to, String(row.version), from);
      w.entries?.next.delete(String(row.version));
      touch(w, String(row.version), { ...toEntry(row), item: to });
    }
  });
}
/** Refuses a change made for `expected` when it is no longer the open
 * version (another client finished it, say), or with none open (null) when one
 * is now; read inside the change's write. */
export function requireExpectedOpen(
  db: Database,
  expected: string | null | undefined,
) {
  if (expected === undefined) return;
  const open = openVersion(db)?.id ?? null;
  if (open === expected) return;
  if (expected === null)
    throw new PlanVersionError(
      "version-changed",
      `Version ${open} was opened meanwhile; nothing was changed. Read the versions again and retry.`,
    );
  throw new PlanVersionError(
    "version-changed",
    `Version ${expected} is no longer the open version${open ? ` (${open} is)` : ""}; nothing was changed. Read the versions again and retry.`,
  );
}

export function planItemsIn(
  target: VersionTarget,
  items: Planned,
  linksOf: LinksOf,
): PlanVersion {
  return writeIn(target, plan(items, linksOf));
}

export function setEntryState(
  store: ArchitectureStore,
  item: string,
  state: "planned" | "dropped" | "carried" | "disabled",
  reason = "",
  /** `entryDigest` of the entry as the caller showed it. */
  expectedEntry?: string,
) {
  return write(store, (w) => {
    const db = w.db;
    const open = requireOpen(db);
    const row = db
      .prepare(
        "SELECT * FROM plan_version_entries WHERE version = ? AND item = ?",
      )
      .get(open.id, item);
    if (!row)
      throw new PlanVersionError(
        "not-in-version",
        `${item} is not in version ${open.id}. Add it to the version first.`,
        [item],
      );
    const entry = toEntry(row);
    if (expectedEntry !== undefined && entryDigest(entry) !== expectedEntry)
      throw new PlanVersionError(
        "entry-changed",
        `${item} changed in version ${open.id} since it was shown; nothing was changed. Read the version again and retry.`,
        [item],
      );
    entry.state = state;
    if (reason) entry.reason = reason;
    else delete entry.reason;
    putEntry(w, open.id, entry);
    // Capture the saved membership before another writer can change it.
    // The later status page may omit it or show derived progress instead.
    return {
      version: open,
      savedEntry: {
        revision: activeRevisionId(db) ?? "",
        outcome: { item, state, entry: entryDigest(entry) },
      },
    };
  });
}

/** Removes a record's entries, inside the caller's transaction: its entry
 * in the open version goes with it; a finished version's entry is that
 * version's history, so a record in one is refused. */
export function removeItemIn(target: VersionTarget, item: string) {
  writeIn(target, (w) => {
    const rows = w.db
      .prepare(
        "SELECT v.id AS id, v.status AS status FROM plan_version_entries e JOIN plan_versions v ON v.id = e.version WHERE e.item = ? ORDER BY v.ordinal",
      )
      .all(item)
      .map((r) => ({ id: String(r.id), status: String(r.status) }));
    const finished = rows.filter((r) => r.status === "finished");
    if (finished.length)
      throw new PlanVersionError(
        "record-in-use",
        `${item} is in finished version ${finished.map((r) => r.id).join(", ")}, whose history keeps it. Mark it superseded instead.`,
        [item],
      );
    for (const { id } of rows) {
      w.db
        .prepare(
          "DELETE FROM plan_version_entries WHERE version = ? AND item = ?",
        )
        .run(id, item);
      // The version's last position is read again after a removal.
      w.entries?.next.delete(id);
      touch(w, id, { removed: item });
    }
  });
}

/** Items named in a refusal; the message gives the total. */
const shownItems = 100;

/** Finishes the open version and starts `next`, streaming the entries twice:
 * once to refuse while any is planned or unverified, once to record each
 * built item's links and plan the carried ones into `next`. */
export function finishVersion(
  store: ArchitectureStore,
  linksOf: (item: string) => readonly ItemLink[],
  progressOf: (version: string) => ProgressContext,
  next: { id: string; title?: string; note?: string; startedFrom: string },
  /** A link the graph could not verify (its file failed, say): an entry
   * recorded as built must have none. */
  unverified: (link: ItemLink) => boolean = () => false,
  /** `entriesDigest` of the version as the caller showed it. */
  expectedEntries?: string,
  /** What becomes of each item neither built, accepted, dropped nor carried: marked
   * carried (into `next`) or dropped, with the reason, in the same change.
   * Without it the finish is refused while any is left. */
  rest?: { state: "carried" | "dropped"; reason?: string },
  /** A record's own status, for the kinds that show how the version ended. */
  statusOf: (item: string) => string | undefined = () => undefined,
): PlanVersion {
  return write(store, (w) => {
    const db = w.db;
    const open = requireOpen(db);
    if (
      expectedEntries !== undefined &&
      entriesDigest(versionEntries(db, open.id)) !== expectedEntries
    )
      throw new PlanVersionError(
        "entry-changed",
        `Version ${open.id} changed since it was shown; nothing was changed. Read the version again and retry.`,
      );
    const progress = progressOf(open.id);
    const unfinished: string[] = [];
    const unsure: string[] = [];
    const left: PlanVersionEntry[] = [];
    let count = 0;
    for (const entry of versionEntries(db, open.id)) {
      const state = progress.state(entry.item);
      if (
        entry.state === "planned" &&
        state === "built" &&
        linksOf(entry.item).some(unverified)
      )
        unsure.push(entry.item);
      if (state !== "planned" && state !== "unverified") continue;
      if (rest) {
        left.push(entry);
        continue;
      }
      count++;
      if (unfinished.length < shownItems) unfinished.push(entry.item);
    }
    if (unsure.length)
      throw new PlanVersionError(
        "graph-not-current",
        `The code graph could not verify the code linked to ${unsure.slice(0, shownItems).join(", ")}${unsure.length > shownItems ? ", …" : ""} (a failed file or an unverifiable link), so finish cannot record it as built; nothing was changed. Repair or re-index that code, then finish again.`,
        unsure.slice(0, shownItems),
      );
    if (count)
      throw new PlanVersionError(
        "unfinished-items",
        `Version ${open.id} still has ${count} item(s) neither built, accepted, dropped nor carried: ${unfinished.join(", ")}${count > unfinished.length ? ", …" : ""}. Build them (and link the code), or mark them dropped or carried; finish with rest "carry" or "drop" marks them all in the same change.`,
        unfinished,
      );
    // Marked after the entries are read: one statement at a time.
    for (const entry of left)
      putEntry(w, open.id, {
        item: entry.item,
        group: entry.group,
        ...(rest?.reason ? { reason: rest.reason } : {}),
        state: rest!.state,
      });
    db.prepare("UPDATE plan_versions SET status = 'finished' WHERE id = ?").run(
      open.id,
    );
    touch(w, open.id);
    const started = insertVersion(w, next);
    for (const entry of versionEntries(db, open.id)) {
      const endedAs = statusOf(entry.item);
      const own = endedAs === undefined ? {} : { endedAs };
      if (entry.state === "planned") {
        // The outcome as progress judged it: built by code, accepted by
        // the design, or dropped (a superseded record).
        const judged = progress.state(entry.item);
        const state =
          judged === "accepted" || judged === "dropped" ? judged : "built";
        putEntry(w, open.id, {
          item: entry.item,
          group: entry.group,
          ...(entry.reason ? { reason: entry.reason } : {}),
          state,
          ...(state === "built"
            ? { links: linksOf(entry.item).map((l) => l.id) }
            : {}),
          ...own,
        });
      } else {
        if (endedAs !== undefined) putEntry(w, open.id, { ...entry, ...own });
        if (entry.state === "carried")
          planInto(w, started.id, [entry], linksOf);
      }
    }
    return started;
  });
}
