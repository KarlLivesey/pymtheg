// SPDX-License-Identifier: MIT
/** How the records of the plan stand, judged once and kept beside the plan's
 * rows for the pages of its list: each record's state, what today's code says
 * is wrong with it, and the open version's work in build order. It is kept in
 * temporary tables of the reader's own connection, which SQLite keeps in a
 * file: nothing here grows in memory with the plan. After a save only the
 * records it can touch are judged again. */
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync as Database } from "node:sqlite";
import type { PlanCode } from "../architecture/plan-code.js";
import {
  askedAbout,
  askedElsewhere,
  looksBuilt,
  type OthersHave,
  type OwnPlan,
} from "../architecture/other-worktrees.js";
import { readingOf } from "../architecture/questions-read.js";
import type { Remarks } from "../shared/elsewhere.js";
import type { OtherCheckout } from "../shared/git-folders.js";
import type { AttentionCauses } from "../shared/plan-list.js";
import { openWork } from "../architecture/plan-next.js";
import type { PlanItem } from "../architecture/schema.js";
import { shownStates } from "../architecture/plan-shown-state.js";
import {
  attempts,
  pausing,
  PlanMoved,
  unsaved,
} from "../architecture/plan-pieces.js";
import { withPlan } from "../architecture/plan-snapshot.js";
import {
  affectedSince,
  comparesAsBefore,
  prefixedId,
  savedRecords,
  standsAsBefore,
} from "../architecture/plan-status-carry.js";
import { storeStateKey } from "../architecture/plan-status-memo.js";
import {
  countProgress,
  emptyCounts,
  type ProgressCounts,
} from "../architecture/plan-version-status.js";
import type { PlanReading } from "../architecture/plan-version-shape.js";
import {
  hasPlanVersionTables,
  openVersion,
  toEntry,
} from "../architecture/plan-versions-table.js";
import {
  hasCodeLinkTable,
  linkedRecordCount,
} from "../architecture/store-records.js";
import {
  storeActiveRevisionId,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { WorkIssue } from "../architecture/work.js";
import { sqlitePrimaryCode } from "../storage/sqlite-errors.js";
import { studioState } from "../shared/stands.js";
import { StudioError } from "./errors.js";
import {
  besideThePlan,
  codeAttentionKey,
  codeChecks,
  codeChecksOf,
  codeStateKey,
  noIndex,
  publishedGraph,
  toldAnew,
  type Differences,
} from "./code-attention.js";
import { keepDesignIssues, type KeptDesignIssues } from "./design-issues.js";
import type { DesignsRead } from "./service-source-attention.js";

/** What the states were judged from. */
interface Judged {
  revision: string;
  /** The code index. While a new one is being made, the last there was. */
  graph: string | null;
  /** The versions and the native plan: with another, or another code index,
   * all of it is judged. */
  whole: string;
}
export interface PlanStanding {
  readonly root: string;
  readonly store: ArchitectureStore;
  /** The plan and the code index as they were when the states were last found
   * to hold. */
  files: string | null;
  judged: Judged | undefined;
  /** Whether nothing was saved since the reading began; none while it is read
   * in one piece, whatever is saved. */
  same: (() => boolean) | undefined;
  /** The records judged at the last change; null for all of them. */
  again: readonly string[] | null;
  /** Another whenever a state, a group or a place in the version is. */
  mark: string;
  /** Whether the code was ever read. */
  codeRead: boolean;
  /** Another whenever anything is that states and the build order rest on:
   * not for a change of wording. */
  basis: string;
  /** The basis the build order was made on. */
  ordered: string | undefined;
  /** What `temp.next` was laid from: that order, and whose questions. */
  next: string | undefined;
  /** And the order by groups (plan-list-groups.ts). */
  grouped: string | undefined;
  /** What the map was laid from (plan-map.ts). */
  laid: string | undefined;
  /** The records judged since it was last looked up where their code is
   * (plan-folder.ts); null for all of them. */
  unplaced: Set<string> | null;
  /** How far the open version was then. */
  progress: ProgressCounts;
  /** What needs attention, in `temp.wrong` (service-plan-list.ts): what it was
   * found from, a key of it, and how many records do not say when they are
   * done. */
  wrong:
    | {
        from: string;
        key: string;
        withoutCheck: number;
        /** The designs it was found by. */
        designs: DesignsRead | undefined;
        /** Its causes, once Home has asked for so many of them. */
        causes?: { most: number; found: AttentionCauses } | undefined;
      }
    | undefined;
  /** What is wrong with connections and designs, kept from save to save. */
  readonly designs: KeptDesignIssues;
  /** What the code checks were made from, and what they found. */
  checked:
    | {
        key: string | null;
        /** Without the files (`codeStateKey`), and when they were read. */
        state: string | null;
        at: number;
        found: string;
        /** The records with code they were compared with. */
        compared: number;
        failed?: string;
      }
    | undefined;
  /** The plan the last whole or carried check was made of, and where it
   * differs from the code: some 200 at most, whatever its size. */
  comparison: { revision: string; differ: Differences | null } | undefined;
}

export function createPlanStanding(
  root: string,
  store: ArchitectureStore,
): PlanStanding {
  store.db.exec(
    `CREATE TEMP TABLE standing (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL) WITHOUT ROWID;
     CREATE TEMP TABLE facts (place INTEGER PRIMARY KEY, id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT);
     CREATE TEMP TABLE stood_entries (version TEXT, item TEXT, position INTEGER, grp TEXT, state TEXT, reason TEXT, baseline TEXT, links TEXT, PRIMARY KEY (version, item)) WITHOUT ROWID;
     CREATE INDEX temp.stood_order ON stood_entries (version, position, item);
     CREATE TEMP TABLE stood_links (id TEXT PRIMARY KEY, body TEXT, removed INTEGER) WITHOUT ROWID;
     CREATE TEMP TABLE trouble (id TEXT PRIMARY KEY, brief TEXT NOT NULL, more INTEGER NOT NULL, drift INTEGER NOT NULL) WITHOUT ROWID;
     CREATE TEMP TABLE code_issues (place INTEGER PRIMARY KEY, id TEXT NOT NULL, issue TEXT NOT NULL);
     CREATE INDEX temp.code_issues_id ON code_issues (id);
     CREATE TEMP TABLE progressed (item TEXT PRIMARY KEY, state TEXT NOT NULL) WITHOUT ROWID;
     CREATE TEMP TABLE code_at (path TEXT NOT NULL, id TEXT NOT NULL, symbol TEXT NOT NULL, PRIMARY KEY (path, id, symbol)) WITHOUT ROWID;
     CREATE INDEX temp.code_at_id ON code_at (id);
     CREATE TEMP TABLE ordered (place INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, waits_for TEXT NOT NULL, waits INTEGER NOT NULL, awaited INTEGER NOT NULL, work TEXT NOT NULL, asks TEXT NOT NULL);
     CREATE TEMP TABLE next (place INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, rank INTEGER NOT NULL, holds INTEGER NOT NULL);`,
  );
  return {
    root,
    store,
    files: null,
    judged: undefined,
    same: undefined,
    again: null,
    mark: "",
    basis: "",
    codeRead: false,
    ordered: undefined,
    next: undefined,
    grouped: undefined,
    laid: undefined,
    unplaced: null,
    progress: emptyCounts(),
    wrong: undefined,
    designs: keepDesignIssues(store.db),
    checked: undefined,
    comparison: undefined,
  };
}

/** The plan's file and the code index as they are now, in few words; null
 * where they say nothing. */
function filesRead({ root, store }: Pick<PlanStanding, "root" | "store">) {
  const state = storeStateKey(root, store),
    graph = publishedGraph(root);
  return { graph, files: state && JSON.stringify([state, graph]) };
}
/** What the plan was read from that is judged, checked and in its order: who
 * asks how a record stands is answered in a moment while `planNow` is the
 * same. */
export const planJudged = (standing: PlanStanding) =>
  standing.checked && standing.ordered === standing.basis
    ? standing.files
    : null;
export const planNow = (root: string, store: ArchitectureStore) =>
  filesRead({ root, store }).files;

/** Runs `use` with the states brought up to date, all of it from one state of
 * the plan. No transaction is held for long, and none across an await: a
 * save in between is found, and the reading begins again. */
export async function withStanding<T>(
  standing: PlanStanding,
  signal: AbortSignal,
  use: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    const still = unsaved(standing.store.db);
    // Taken first: files changed since are found changed the next time.
    const { graph, files } = filesRead(standing);
    // An index being made says nothing yet; once there was one, it does.
    if (graph !== null) standing.codeRead = graph !== noIndex;
    const last = attempt >= attempts;
    standing.same = last ? undefined : still;
    try {
      if (!files || files !== standing.files || !standing.judged)
        await judge(standing, signal);
      const value = await use();
      if (standing.same?.() === false) continue;
      standing.files = files;
      return value;
    } catch (error) {
      if (sqlitePrimaryCode(error) === 13)
        throw new StudioError(
          507,
          "There is no room for the temporary files the plan is read with. Free space where temporary files are kept, then try again.",
        );
      // What fails in the middle of a save is read again, too.
      if (!(error instanceof PlanMoved) && standing.same?.() !== false)
        throw error;
    }
  }
}

/** The plan and its code, read in one transaction, which `pause` ends and
 * begins again once it has lasted a moment. */
export function read<T>(
  { root, store: { db }, same }: PlanStanding,
  signal: AbortSignal,
  use: (plan: PlanReading, code: PlanCode, pause: () => void) => T,
) {
  const pause = pausing(db, same);
  return withPlan(
    { root, storedGraph: true, designLoaded: true, orEmpty: true, signal },
    false,
    (_store, plan, code) => use(plan, code, pause),
  );
}

async function judge(standing: PlanStanding, signal: AbortSignal) {
  const { store, judged: earlier } = standing,
    { db } = store;
  // Whatever ends this before its end leaves nothing to go on from.
  standing.judged = undefined;
  standing.files = null;
  await read(standing, signal, (plan, code, pause) => {
    const now: Judged = {
      revision: plan.revision,
      graph: code.graphKey ?? earlier?.graph ?? null,
      whole: JSON.stringify([
        hasPlanVersionTables(db)
          ? db
              .prepare("SELECT id, status FROM plan_versions ORDER BY ordinal")
              .all()
          : [],
        [...plan.records.nativeDocuments].sort(),
      ]),
    };
    pause();
    const first = !earlier;
    const moved = changedEntries(db, first);
    pause();
    for (const id of changedLinks(db, first)) moved.add(id);
    const apart =
      earlier?.whole === now.whole &&
      earlier.graph === now.graph &&
      !prefixedId(db);
    const saved =
      apart && !moved.size
        ? savedRecords(store, earlier.revision, now.revision)
        : "";
    const asBefore = typeof saved !== "string" && standsAsBefore(saved);
    const touched = asBefore
      ? new Set<string>()
      : apart
        ? touchedSince(store, earlier.revision, now.revision, moved)
        : undefined;
    if (!asBefore) standing.basis = randomUUID();
    pause();
    let records: Iterable<Facts>;
    if (touched) {
      db.prepare(
        "DELETE FROM temp.standing WHERE id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify([...touched]));
      records = [...touched].flatMap((id) => plan.records.record(id) ?? []);
    } else {
      // Read from a copy, a page at a time: an open cursor, whatever it reads,
      // keeps the plan from being saved.
      db.exec("DELETE FROM temp.standing; DELETE FROM temp.facts");
      const copy = db.prepare("INSERT INTO temp.facts VALUES (NULL, ?, ?, ?)");
      for (const { id, kind, status } of plan.records.facts())
        copy.run(id, kind, status);
      records = copiedFacts(db);
    }
    const keep = db.prepare(
      "INSERT INTO temp.standing VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, state = excluded.state",
    );
    const isOpen = hasPlanVersionTables(db) && !!openVersion(db);
    for (const [{ id, kind }, { state }] of shownStates(
      db,
      plan,
      code,
      records,
      pause,
    ))
      keep.run(id, kind, studioState(state, kind, isOpen));
    if (!touched) db.exec("DELETE FROM temp.facts");
    if (
      !touched ||
      touched.size ||
      moved.size ||
      earlier?.revision !== now.revision
    )
      standing.mark = randomUUID();
    if (!touched) standing.unplaced = null;
    else for (const id of touched) standing.unplaced?.add(id);
    standing.judged = now;
    standing.again = touched ? [...touched].sort() : null;
  });
}
type Facts = Pick<PlanItem, "id" | "kind" | "status">;
export const pageRows = 256;
function* copiedFacts(db: Database) {
  const page = db.prepare(
    `SELECT place, id, kind, status FROM temp.facts WHERE place > ? ORDER BY place LIMIT ${pageRows}`,
  );
  for (let after = 0; ; ) {
    const rows = page.all(after) as unknown as (Facts & { place: number })[];
    yield* rows;
    if (rows.length < pageRows) return;
    after = rows.at(-1)!.place;
  }
}
/** A version's entries in its order, from the copy of them. */
function* copiedEntries(db: Database, version: string) {
  const page = db.prepare(
    `SELECT * FROM temp.stood_entries WHERE version = ? AND (position, item) > (?, ?) ORDER BY position, item LIMIT ${pageRows}`,
  );
  for (let after: [number, string] = [-1, ""]; ; ) {
    const rows = page.all(version, ...after);
    for (const row of rows) yield toEntry(row);
    if (rows.length < pageRows) return;
    const { position, item } = rows.at(-1)!;
    after = [Number(position), String(item)];
  }
}

function touchedSince(
  store: ArchitectureStore,
  earlier: string,
  head: string,
  moved: Iterable<string>,
) {
  try {
    const touched = affectedSince(store, earlier, head, moved);
    return typeof touched === "string" ? undefined : touched;
  } catch {
    // What the saves changed cannot be read: judged in full.
    return undefined;
  }
}

/** The items whose entry in a version is another than when it was last read;
 * the entries are remembered as they are now. */
function changedEntries(db: Database, first: boolean): Set<string> {
  if (!hasPlanVersionTables(db)) return new Set();
  const columns =
    "version, item, position, grp, state, reason, baseline, links";
  return changedRows(
    db,
    "plan_version_entries",
    "temp.stood_entries",
    columns,
    ["version", "item"],
    ["position", "grp", "state", "reason", "baseline", "links"],
    "item",
    first,
  );
}
/** The records with a code link that is another than when it was last read. */
function changedLinks(db: Database, first: boolean): Set<string> {
  if (!hasCodeLinkTable(db)) return new Set();
  return changedRows(
    db,
    "code_links",
    "temp.stood_links",
    "id, body, removed",
    ["id"],
    ["body", "removed"],
    "substr(json_extract(body, '$.record'), 6)",
    first,
  );
}
function changedRows(
  db: Database,
  table: string,
  stood: string,
  columns: string,
  keys: string[],
  values: string[],
  named: string,
  /** Nothing was read before: all of it is new, and nobody asks which. */
  first: boolean,
): Set<string> {
  const same = keys.map((key) => `a.${key} = b.${key}`).join(" AND ");
  const other = values.map((name) => `a.${name} IS NOT b.${name}`).join(" OR ");
  const changed = new Set<string>();
  // Those that are new or another now, then those there were.
  if (!first)
    for (const [from, against] of [
      [table, stood],
      [stood, table],
    ])
      for (const row of db
        .prepare(
          `SELECT ${named} AS name FROM ${from} AS a WHERE NOT EXISTS (SELECT 1 FROM ${against} AS b WHERE ${same} AND NOT (${other}))`,
        )
        .iterate())
        changed.add(String(row.name));
  if (first || changed.size)
    db.exec(
      `DELETE FROM ${stood}; INSERT INTO ${stood} (${columns}) SELECT ${columns} FROM ${table}`,
    );
  return changed;
}

/** The state of one record, by its ID in the plan. */
export function standingOf(standing: PlanStanding) {
  const one = standing.store.db.prepare(
    "SELECT state FROM temp.standing WHERE id = ?",
  );
  return (id: string) => one.get(id)?.state as string | undefined;
}
/** Brings `temp.ordered` up to date: the open version's work in the order it
 * can be built, and how far the version is, of each of its records in
 * `temp.progressed`. */
export async function orderStanding(
  standing: PlanStanding,
  signal: AbortSignal,
) {
  if (standing.ordered === standing.basis) return;
  standing.ordered = undefined;
  const { db } = standing.store;
  await read(standing, signal, (plan, code, pause) => {
    const progress = (standing.progress = emptyCounts());
    db.exec("DELETE FROM temp.ordered; DELETE FROM temp.progressed");
    const counts = db.prepare("INSERT INTO temp.progressed VALUES (?, ?)");
    const keep = db.prepare(
      "INSERT INTO temp.ordered VALUES (NULL, ?, ?, ?, ?, ?, ?)",
    );
    const work = openWork(db, plan, code, {
      // The entries as they were just read, from the copy of them.
      entries: (open) => copiedEntries(db, open),
      pause,
      judged: (state, item) => {
        countProgress(progress, state);
        counts.run(item, state);
      },
    });
    for (const { item, waitsFor, waits, awaited, work: kind, asks } of work)
      keep.run(
        "plan:" + item,
        JSON.stringify(waitsFor),
        waits,
        awaited,
        kind,
        JSON.stringify(asks),
      );
  });
  standing.ordered = standing.basis;
}

/** What the other worktrees are looked at with. The order is up to date. */
export const ownStanding = (
  standing: PlanStanding,
  others: readonly OtherCheckout[],
  signal: AbortSignal,
): Promise<OwnPlan> =>
  read(standing, signal, (plan, code) => {
    const { root, store } = standing;
    return {
      outstanding: new Set(
        store.db
          .prepare("SELECT substr(id, 6) AS id FROM temp.ordered")
          .all()
          .map(({ id }) => String(id)),
      ),
      asked: askedElsewhere(readingOf(root, plan, { store, code }, others)),
    };
  });
/** What is said beside the records that are left to build here. */
export const remarksOf = (
  standing: PlanStanding,
  have: OthersHave,
  signal: AbortSignal,
): Promise<Remarks> =>
  read(standing, signal, (plan, code) => {
    const left = standing.store.db.prepare(
        "SELECT 1 FROM temp.ordered WHERE id = ?",
      ),
      remarks: Remarks = {};
    for (const id of new Set([...have.built.keys(), ...have.asked.keys()])) {
      const record = left.get("plan:" + id) && plan.records.record(id);
      if (!record) continue;
      const elsewhere = looksBuilt(have, record, code),
        askedThere = askedAbout(have, record);
      if (elsewhere.length || askedThere.length)
        remarks[id] = {
          ...(elsewhere.length ? { elsewhere } : {}),
          ...(askedThere.length ? { askedThere } : {}),
        };
    }
    return remarks;
  });

const lookAgainMs = 10_000;
/** Brings `temp.trouble` up to date: what today's code says is wrong with each
 * record. A check that fails is said (`checked.failed`), not taken for a clean
 * one. Without a watch of the files they are looked at again when the list is
 * asked for from its beginning, but not for every letter typed. */
export async function checkStanding(standing: PlanStanding, first: boolean) {
  const { root, store } = standing;
  const key = await codeAttentionKey(root, store);
  const state = key ?? codeStateKey(root, store),
    { checked } = standing;
  if (
    checked &&
    (key
      ? key === checked.key
      : state === checked.state &&
        (!first || performance.now() - checked.at < lookAgainMs))
  )
    return;
  // The plan can be saved while it is compared, and saved back to what it was:
  // what was found then would pass for this revision's for good.
  const still = unsaved(store.db);
  const revision = storeActiveRevisionId(store) ?? "";
  if (await checkSaved(standing, revision, still, key, state, first)) return;
  standing.comparison = undefined;
  let issues: WorkIssue[] = [],
    failed: string | undefined;
  try {
    const checks = await codeChecks(root, true);
    ({ issues } = checks);
    if (!checks.complete)
      failed = "The plan could not be compared with the code.";
    else if (still()) standing.comparison = { revision, differ: checks.differ };
  } catch (error) {
    failed = error instanceof Error ? error.message : String(error);
  }
  const { db } = store;
  const found =
    (failed ?? "") +
    atOnce(db, () => {
      db.exec("DELETE FROM temp.trouble; DELETE FROM temp.code_issues");
      return keepIssues(db, issues);
    });
  standing.checked = {
    // One that failed is made again.
    key: failed ? null : key,
    state: failed ? null : state,
    at: performance.now(),
    found,
    compared: linkedRecordCount(db),
    ...(failed ? { failed } : {}),
  };
}
/** After saves that left plan and code to compare as they did, looks only at
 * the records they changed. False where that is not known: all is to be. */
async function checkSaved(
  standing: PlanStanding,
  revision: string,
  still: () => boolean,
  key: string | null,
  state: string | null,
  first: boolean,
): Promise<boolean> {
  const { root, store, checked, comparison } = standing;
  if (!checked || checked.failed || !comparison) return false;
  const [now, then] = key ? [key, checked.key] : [state, checked.state];
  if (
    !now ||
    !then ||
    besideThePlan(now) !== besideThePlan(then) ||
    // Without a watch the files are looked at again as before.
    (!key && first && performance.now() - checked.at >= lookAgainMs)
  )
    return false;
  const saved = savedRecords(store, comparison.revision, revision);
  if (typeof saved === "string" || !comparesAsBefore(saved)) return false;
  const records = toldAnew(
    comparison.differ,
    saved.map(({ id }) => "plan:" + id),
  );
  let issues: WorkIssue[] = [];
  try {
    if (records.length)
      issues = await codeChecksOf(root, records, comparison.differ);
  } catch {
    // Said by the whole check, if it fails there too.
    return false;
  }
  // Whatever ends this before its end leaves nothing to go on from.
  standing.checked = undefined;
  const { db } = store;
  const list = JSON.stringify(records);
  const some = "WHERE id IN (SELECT value FROM json_each(?))";
  const before = db
    .prepare(`SELECT issue FROM temp.code_issues ${some} ORDER BY id, place`)
    .all(list)
    .map((row) => String(row.issue));
  atOnce(db, () => {
    db.prepare(`DELETE FROM temp.code_issues ${some}`).run(list);
    db.prepare(`DELETE FROM temp.trouble ${some}`).run(list);
    keepIssues(db, issues);
  });
  const after = db
    .prepare(`SELECT issue FROM temp.code_issues ${some} ORDER BY id, place`)
    .all(list)
    .map((row) => String(row.issue));
  standing.comparison = still() ? { ...comparison, revision } : undefined;
  standing.checked = {
    ...checked,
    key,
    state,
    found:
      JSON.stringify(before) === JSON.stringify(after)
        ? checked.found
        : createHash("sha256")
            .update(JSON.stringify([checked.found, after]))
            .digest("hex"),
  };
  return true;
}
/** Writes to the temporary tables as one: each write by itself ends with a walk
 * over all of them that is in memory. */
function atOnce<T>(db: Database, write: () => T): T {
  if (db.isTransaction) return write();
  db.exec("BEGIN");
  try {
    const written = write();
    db.exec("COMMIT");
    return written;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
/** The same for rows that come while the plan is read: a page of them at a
 * time, as a transaction that is open for all of the reading would keep a save
 * waiting for its end. */
export function pagedWrites(db: Database) {
  let rows: (() => void)[] = [];
  const write = () => {
    atOnce(db, () => {
      for (const row of rows) row();
    });
    rows = [];
  };
  return {
    add: (row: () => void) => {
      if (rows.push(row) === pageRows) write();
    },
    /** Writes those that are left. */
    end: write,
  };
}
/** Adds these to what is known to be wrong, and says all of it in short. */
function keepIssues(db: Database, issues: readonly WorkIssue[]) {
  const keepIssue = db.prepare(
    "INSERT INTO temp.code_issues VALUES (NULL, ?, ?)",
  );
  for (const issue of issues) keepIssue.run(issue.id, JSON.stringify(issue));
  const keep = db.prepare("INSERT INTO temp.trouble VALUES (?, ?, ?, 1)");
  const digest = createHash("sha256");
  for (const [id, briefs] of troubles(issues)) {
    keep.run(id, [...briefs][0]!, briefs.size - 1);
    digest.update(JSON.stringify([id, ...briefs]));
  }
  return digest.digest("hex");
}
/** What the code says is wrong with one record, in full. */
export const codeIssuesOf = (standing: PlanStanding, id: string) =>
  standing.store.db
    .prepare("SELECT issue FROM temp.code_issues WHERE id = ? ORDER BY place")
    .all(id)
    .map((row) => JSON.parse(String(row.issue)) as WorkIssue);

/** What is wrong with each record, each thing once. */
function troubles(issues: readonly WorkIssue[]) {
  const found = new Map<string, Set<string>>();
  for (const { id, brief, message } of issues) {
    let briefs = found.get(id);
    if (!briefs) found.set(id, (briefs = new Set()));
    briefs.add(brief ?? message);
  }
  return found;
}
