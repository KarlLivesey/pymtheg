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
import { openWork } from "../architecture/plan-next.js";
import type { PlanItem } from "../architecture/schema.js";
import { shownStates } from "../architecture/plan-shown-state.js";
import { withPlan } from "../architecture/plan-snapshot.js";
import {
  affectedSince,
  prefixedId,
} from "../architecture/plan-status-carry.js";
import { storeStateKey } from "../architecture/plan-status-memo.js";
import type { PlanReading } from "../architecture/plan-version-shape.js";
import { hasPlanVersionTables } from "../architecture/plan-versions-table.js";
import { hasCodeLinkTable } from "../architecture/store-records.js";
import type { ArchitectureStore } from "../architecture/store.js";
import type { WorkIssue } from "../architecture/work.js";
import { codeAttentionKey, codeChecks, codeStateKey } from "./code-attention.js";

/** What the states were judged from. */
interface Judged {
  revision: string;
  /** The code, the versions and the native plan: judged in full when another. */
  whole: string;
}
export interface PlanStanding {
  readonly root: string;
  readonly store: ArchitectureStore;
  /** The files as they were when the states were last found to hold. */
  files: string | null;
  judged: Judged | undefined;
  /** The records judged at the last change; null for all of them. */
  again: readonly string[] | null;
  /** Another whenever a state, a group or a place in the version is. */
  mark: string;
  /** The mark the build order was made at. */
  ordered: string | undefined;
  /** What needs attention, in `temp.wrong` (service-plan-list.ts): what it was
   * found from, a key of it, and how many records do not say when they are
   * done. */
  wrong: { from: string; key: string; withoutCheck: number } | undefined;
  /** What the code checks were made from, and what they found. */
  checked:
    | {
        key: string | null;
        /** Without the files (`codeStateKey`), and when they were read. */
        state: string | null;
        at: number;
        found: string;
        failed?: string;
      }
    | undefined;
}

export function createPlanStanding(
  root: string,
  store: ArchitectureStore,
): PlanStanding {
  store.db.exec(
    `CREATE TEMP TABLE standing (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL) WITHOUT ROWID;
     CREATE TEMP TABLE stood_entries (version TEXT, item TEXT, position INTEGER, grp TEXT, state TEXT, baseline TEXT, links TEXT, PRIMARY KEY (version, item)) WITHOUT ROWID;
     CREATE TEMP TABLE stood_links (id TEXT PRIMARY KEY, body TEXT, removed INTEGER) WITHOUT ROWID;
     CREATE TEMP TABLE trouble (id TEXT PRIMARY KEY, brief TEXT NOT NULL, more INTEGER NOT NULL) WITHOUT ROWID;
     CREATE TEMP TABLE ordered (place INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, waits_for TEXT, waits INTEGER NOT NULL);`,
  );
  return {
    root,
    store,
    files: null,
    judged: undefined,
    again: null,
    mark: "",
    ordered: undefined,
    wrong: undefined,
    checked: undefined,
  };
}

/** Runs `use` with the states brought up to date, in one reading of the plan:
 * nothing is saved between them and what `use` reads. What is kept is kept
 * only when all of it was read. */
export async function withStanding<T>(
  standing: PlanStanding,
  signal: AbortSignal,
  use: () => Promise<T>,
): Promise<T> {
  const { db } = standing.store;
  // Taken first: files changed since are found changed the next time.
  const files = storeStateKey(standing.root, standing.store);
  const before = { ...standing };
  db.exec("BEGIN");
  try {
    if (!files || files !== standing.files || !standing.judged)
      await judge(standing, signal);
    const value = await use();
    db.exec("COMMIT");
    standing.files = files;
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    Object.assign(standing, before);
    throw error;
  }
}

/** The plan and its code, read in the transaction that is open. */
function read<T>(
  { root }: PlanStanding,
  signal: AbortSignal,
  use: (plan: PlanReading, code: PlanCode) => T,
) {
  return withPlan(
    { root, storedGraph: true, designLoaded: true, orEmpty: true, signal },
    false,
    (_store, plan, code) => use(plan, code),
  );
}

async function judge(standing: PlanStanding, signal: AbortSignal) {
  const { store } = standing,
    { db } = store;
  await read(standing, signal, (plan, code) => {
    const now: Judged = {
      revision: plan.revision,
      whole: JSON.stringify([
        code.graphKey,
        hasPlanVersionTables(db)
          ? db
              .prepare("SELECT id, status FROM plan_versions ORDER BY ordinal")
              .all()
          : [],
        [...plan.records.nativeDocuments].sort(),
      ]),
    };
    const first = !standing.judged;
    const moved = [...changedEntries(db, first), ...changedLinks(db, first)];
    const touched =
      standing.judged?.whole === now.whole && !prefixedId(db)
        ? touchedSince(store, standing.judged.revision, now.revision, moved)
        : undefined;
    const keep = db.prepare(
      "INSERT INTO temp.standing VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, state = excluded.state",
    );
    let records: Iterable<Pick<PlanItem, "id" | "kind" | "status">>;
    if (touched) {
      db.prepare(
        "DELETE FROM temp.standing WHERE id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify([...touched]));
      records = [...touched].flatMap((id) => plan.records.record(id) ?? []);
    } else {
      db.exec("DELETE FROM temp.standing");
      records = plan.records.facts();
    }
    for (const [{ id, kind }, state] of shownStates(db, plan, code, records))
      keep.run(id, kind, state);
    if (
      !touched ||
      touched.size ||
      moved.length ||
      standing.judged?.revision !== now.revision
    )
      standing.mark = randomUUID();
    standing.judged = now;
    standing.again = touched ? [...touched].sort() : null;
  });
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
  const columns = "version, item, position, grp, state, baseline, links";
  return changedRows(
    db,
    "plan_version_entries",
    "temp.stood_entries",
    columns,
    ["version", "item"],
    ["position", "grp", "state", "baseline", "links"],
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
/** The records counted by kind and state, in that order. */
export const standingCounts = (standing: PlanStanding) =>
  standing.store.db
    .prepare(
      "SELECT kind, state, COUNT(*) AS n FROM temp.standing GROUP BY kind, state",
    )
    .all()
    .map((r) => ({
      kind: String(r.kind),
      status: String(r.state),
      count: Number(r.n),
    }));

/** Brings `temp.ordered` up to date: the open version's work in the order it
 * can be built. */
export async function orderStanding(
  standing: PlanStanding,
  signal: AbortSignal,
) {
  if (standing.ordered === standing.mark) return;
  const { db } = standing.store;
  await read(standing, signal, (plan, code) => {
    db.exec("DELETE FROM temp.ordered");
    const keep = db.prepare("INSERT INTO temp.ordered VALUES (NULL, ?, ?, ?)");
    for (const { item, waitsFor, waits } of openWork(db, plan, code))
      keep.run("plan:" + item, waitsFor, waits);
  });
  standing.ordered = standing.mark;
}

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
  let issues: WorkIssue[] = [],
    failed: string | undefined;
  try {
    const checks = await codeChecks(root, true);
    ({ issues } = checks);
    if (!checks.complete)
      failed = "The plan could not be compared with the code.";
  } catch (error) {
    failed = error instanceof Error ? error.message : String(error);
  }
  const { db } = store;
  db.exec("DELETE FROM temp.trouble");
  const keep = db.prepare("INSERT INTO temp.trouble VALUES (?, ?, ?)");
  const found = troubles(issues);
  const digest = createHash("sha256").update(failed ?? "");
  for (const [id, briefs] of found) {
    keep.run(id, [...briefs][0]!, briefs.size - 1);
    digest.update(JSON.stringify([id, ...briefs]));
  }
  standing.checked = {
    // One that failed is made again.
    key: failed ? null : key,
    state: failed ? null : state,
    at: performance.now(),
    found: digest.digest("hex"),
    ...(failed ? { failed } : {}),
  };
}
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
