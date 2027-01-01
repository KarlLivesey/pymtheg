// SPDX-License-Identifier: MIT
/** The records of the plan with code in a folder, by its entries, or in a file,
 * by its declarations. Where their
 * code is now is looked up when a folder is first asked for, and then only
 * for the records judged anew (plan-standing.ts). */
import type { DatabaseSync as Database } from "node:sqlite";
import { openVersion } from "../architecture/plan-versions-table.js";
import { folderBounds, folderRange } from "../graph/store-folders.js";
import type { PlanOfFile } from "../shared/code-file.js";
import {
  recordsListed,
  type FolderRecords,
  type PlanOfFolder,
  type RecordsAt,
} from "../shared/code-folder.js";
import { driftColumn, joinDrift } from "./plan-drifted.js";
import { counting, kindOf, namedAtMost } from "./plan-roof.js";
import { pageRows, read, type PlanStanding } from "./plan-standing.js";

/** Keeps in `temp.code_at` in which files the code of each record is, and which
 * declaration there; what is gone is in none. */
async function placeRecords(standing: PlanStanding, signal: AbortSignal) {
  const { unplaced } = standing,
    { db } = standing.store;
  if (unplaced && !unplaced.size) return;
  await read(standing, signal, (_plan, code, pause) => {
    const put = db.prepare(
      "INSERT OR IGNORE INTO temp.code_at VALUES (?, ?, ?)",
    );
    const place = (ids: readonly string[]) => {
      for (const [id, links] of code.placesNear(ids))
        for (const { graphId, path } of links)
          if (graphId) put.run(path, id, graphId);
      pause();
    };
    if (unplaced) {
      const ids = [...unplaced];
      db.prepare(
        "DELETE FROM temp.code_at WHERE id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify(ids));
      for (let i = 0; i < ids.length; i += pageRows)
        place(ids.slice(i, i + pageRows));
    } else {
      db.exec("DELETE FROM temp.code_at");
      for (const ids of linkedRecords(db)) place(ids);
    }
    // A code index that is just being written is asked again.
    if (code.graphKey !== null) standing.unplaced = new Set();
  });
}
const recordOf = "substr(json_extract(l.body, '$.record'), 6)";
/** The records with code, a page at a time. */
function* linkedRecords(db: Database) {
  const page = db.prepare(
    `SELECT l.id, ${recordOf} AS record FROM temp.stood_links AS l WHERE l.removed = 0 AND l.id > ? ORDER BY l.id LIMIT ${pageRows}`,
  );
  for (let after = ""; ; ) {
    const rows = page.all(after);
    yield [...new Set(rows.map(({ record }) => String(record)))];
    if (rows.length < pageRows) return;
    after = String(rows.at(-1)!.id);
  }
}

const none = { total: 0, counts: [] };
/** Where code is, is not known before a first index is finished: whatever an
 * earlier one said, or a part of this one would. */
export const unknownPlaces: PlanOfFolder = {
  records: none,
  noCode: null,
  entries: [],
};

/** How the records of `these` stand, a query of their `id`s and the `child`
 * each is counted in. The states, what the code contradicts and the build
 * order are up to date. */
const standingOf = (these: string) => `FROM (${these}) AS h
  JOIN temp.standing AS s ON s.id = h.id
  ${joinDrift("'plan:' || h.id")}
  LEFT JOIN temp.ordered AS o ON o.id = 'plan:' || h.id`;
const kinds = `s.state, s.kind, ${driftColumn}, o.asks`;

type Values = Record<string, string | number>;
/** The records of `these` by their `child`. */
function counted(db: Database, these: string, values: Values) {
  const found = new Map<string, FolderRecords>();
  const rows = db.prepare(
    `SELECT h.child, count(*) AS n, ${kinds} ${standingOf(these)} GROUP BY 1, 3, 4, 5, 6`,
  );
  // The whole folder is not counted by its width.
  rows.setAllowUnknownNamedParameters(true);
  for (const row of rows.iterate(values)) {
    const child = String(row.child),
      count = Number(row.n);
    let records = found.get(child);
    if (!records) found.set(child, (records = { total: 0, counts: [] }));
    records.total += count;
    records.counts.push({ ...kindOf(row), count });
  }
  return found;
}
/** Names those of the groups that are `named`, all of them or only those that
 * differ from their code. */
function nameThem(
  db: Database,
  these: string,
  values: Values,
  found: ReadonlyMap<string, FolderRecords>,
  named: Iterable<string> = found.keys(),
  as: "slates" | "differing" = "slates",
  most = namedAtMost,
) {
  const which = JSON.stringify([...named]);
  if (which === "[]") return;
  const rows = db.prepare(
    `SELECT * FROM (SELECT h.child, h.id, (SELECT r.title FROM plan_records AS r WHERE r.id = h.id LIMIT 1) AS title, ${kinds}, o.place,
       row_number() OVER (PARTITION BY h.child ORDER BY o.place, h.id) AS nth ${standingOf(these)}
       WHERE h.child IN (SELECT value FROM json_each(:named))${as === "differing" ? " AND t.id IS NOT NULL" : ""})
     WHERE nth <= ${most} ORDER BY child, nth`,
  );
  rows.setAllowUnknownNamedParameters(true);
  for (const row of rows.iterate({ ...values, named: which }))
    (found.get(String(row.child))![as] ??= []).push({
      id: "plan:" + String(row.id),
      title: String(row.title ?? row.id),
      ...kindOf(row),
    });
}
/** Names each of the groups that are not too large, and of a larger one those
 * that differ: how many there are leads to them. */
function nameMost(
  db: Database,
  these: string,
  values: Values,
  found: ReadonlyMap<string, FolderRecords>,
) {
  const all = [...found],
    isSmall = ([, { total }]: (typeof all)[number]) => total <= namedAtMost;
  const names = (some: typeof all) => some.map(([child]) => child);
  nameThem(db, these, values, found, names(all.filter(isSmall)));
  nameThem(
    db,
    these,
    values,
    found,
    names(all.filter((one) => !isSmall(one))),
    "differing",
  );
}

/** The records of `these` by their `child`, of each the first page by name:
 * how many another has says nothing of it. */
export function recordsOf(
  db: Database,
  these: string,
  values: Values = {},
): ReadonlyMap<string, FolderRecords> {
  const found = counted(db, these, values);
  nameThem(db, these, values, found, found.keys(), "slates", recordsListed);
  return found;
}

export async function planOfFolder(
  standing: PlanStanding,
  { dir, entries, topmost }: FolderAsk,
  signal: AbortSignal,
): Promise<PlanOfFolder> {
  await placeRecords(standing, signal);
  const { db } = standing.store,
    { values, childOf, inside } = folderBounds(dir),
    within = `FROM temp.code_at WHERE ${inside("path")}`;
  const whole = counted(
    db,
    `SELECT DISTINCT '' AS child, id ${within}`,
    values,
  );
  const inEntries = `SELECT DISTINCT ${childOf("path")} AS child, id ${within} AND ${childOf("path")} IN (SELECT value FROM json_each(:entries))`;
  const ofEntries = { ...values, entries: JSON.stringify(entries) };
  const found = counted(db, inEntries, ofEntries);
  const version = topmost ? openVersion(db)?.id : undefined;
  const waiting = `SELECT '' AS child, e.item AS id FROM plan_version_entries AS e
    JOIN temp.progressed AS p ON p.item = e.item
    WHERE e.version = :version AND p.state NOT IN (${counting("gone")}, ${counting("done")}) AND e.item NOT IN (SELECT id FROM temp.code_at)`;
  const ofVersion = { version: version ?? "" };
  const without =
    version === undefined ? undefined : counted(db, waiting, ofVersion);
  nameMost(db, inEntries, ofEntries, found);
  if ((without?.get("")?.total ?? Infinity) <= namedAtMost)
    nameThem(db, waiting, ofVersion, without!);
  return {
    records: whole.get("") ?? none,
    noCode: without ? (without.get("") ?? none) : null,
    entries: [...found],
  };
}
/** The records with code in one file, by the declaration that is. */
export async function planOfFile(
  standing: PlanStanding,
  path: string,
  signal: AbortSignal,
): Promise<PlanOfFile> {
  await placeRecords(standing, signal);
  const { db } = standing.store,
    values = { path },
    within = "FROM temp.code_at WHERE path = :path";
  const byName = `SELECT symbol AS child, id ${within}`;
  const names = counted(db, byName, values);
  nameThem(db, byName, values, names);
  const whole = counted(
    db,
    `SELECT DISTINCT '' AS child, id ${within}`,
    values,
  );
  return { records: whole.get("") ?? none, names: [...names] };
}
/** A page of the records with code in a folder or a file. */
export async function recordsAt(
  standing: PlanStanding,
  asked: {
    path: string;
    offset: number;
    symbol?: string | undefined;
    /** Those alone that differ from their code. */
    differs?: boolean | undefined;
  },
  signal: AbortSignal,
): Promise<RecordsAt> {
  await placeRecords(standing, signal);
  const { path, symbol } = asked,
    { db } = standing.store,
    { prefix = "", end = "" } = path ? folderRange(path) : {};
  const at = `SELECT DISTINCT '' AS child, id FROM temp.code_at ${symbol ? "WHERE symbol = :symbol" : path ? "WHERE path = :path OR (path >= :prefix AND path < :end)" : ""}`,
    values: Values = symbol ? { symbol } : path ? { path, prefix, end } : {};
  const those = asked.differs
    ? `SELECT child, id FROM (${at}) WHERE 'plan:' || id IN (SELECT id FROM temp.trouble WHERE drift = 1)`
    : at;
  return recordsPage(db, those, values, asked.offset);
}
/** Of the records of `at`, all with the one `child` "", a page by their order in
 * the plan: the last there is where that one is gone. */
export function recordsPage(
  db: Database,
  at: string,
  values: Values,
  from: number,
): RecordsAt {
  const total = counted(db, at, values).get("")?.total ?? 0;
  const last = Math.floor(Math.max(0, total - 1) / recordsListed);
  const offset = Math.min(from, last * recordsListed);
  const items = db
    .prepare(
      `SELECT h.id, r.title, substr(json_extract(r.body, '$.detail'), 1, 300) AS gist, ${kinds} ${standingOf(at)}
       LEFT JOIN plan_records AS r ON r.rowid = (SELECT rowid FROM plan_records WHERE id = h.id LIMIT 1)
       ORDER BY o.place, h.id LIMIT ${recordsListed} OFFSET :offset`,
    )
    .all({ ...values, offset })
    .map((row) => {
      const gist = String(row.gist ?? "")
        .trim()
        .split("\n", 1)[0];
      return {
        id: "plan:" + String(row.id),
        title: String(row.title ?? row.id),
        ...kindOf(row),
        ...(gist ? { gist } : {}),
      };
    });
  return { total, offset, items };
}
export interface FolderAsk {
  dir: string;
  /** The names of its entries to be counted. */
  entries: readonly string[];
  /** Whether it is the first there is anything to choose in. */
  topmost: boolean;
  /** Whether a first index is still to be finished. */
  early: boolean;
}
