// SPDX-License-Identifier: MIT
/** From when to when the changes of the plan are told, and from when they are
 * known: by the numbers of the log. */
import type { DatabaseSync as Database } from "node:sqlite";
import { importedRanges, importedSaves, lastSave } from "./imported-saves.js";
import type { PlanLine } from "./saved-on.js";
import { hasRecordHistory } from "./save-runs.js";

export const savesFrom =
  "FROM checkpoint_log AS l JOIN checkpoints AS c ON c.id = l.checkpoint";

/** The saves that are told of; none where `begins` is after `upTo`. */
export interface ToldTime {
  /** The first of the time, and the first of which it is known what it did. */
  first: number;
  begins: number;
  upTo: number;
  /** The last save of the time of which it is not known what it changed. */
  lost: number;
}
export function toldTime(
  db: Database,
  line: PlanLine,
  since: string | undefined,
  newest = Number.MAX_SAFE_INTEGER,
): ToldTime {
  const upTo = Math.min(newest, lastSave(db)),
    first = firstSaveOf(db, since, upTo),
    lost = lastUnknown(db, line, first, upTo),
    from = first ?? upTo + 1;
  return { first: from, begins: Math.max(from, lost + 1), upTo, lost };
}

/** The first save since a time; none where nothing was saved since. */
function firstSaveOf(db: Database, since: string | undefined, upTo: number) {
  if (since === undefined) return 1;
  const { n } = db
    .prepare(
      `SELECT min(l.ordinal) AS n ${savesFrom} WHERE c.created >= ? AND l.ordinal <= ?`,
    )
    .get(since, upTo)!;
  return n === null ? undefined : Number(n);
}

/** The last save of the time of which it is not known what it changed; 0 where
 * all is known. Only a save that the plan of today came from can be one: what
 * lies beside its line, as an imported branch, changed nothing in it. */
export function lastUnknown(
  db: Database,
  line: PlanLine,
  first: number | undefined,
  upTo: number,
) {
  const end = line.goesOnBefore;
  return Math.max(
    lastImported(db, line, first, upTo),
    end === undefined ? 0 : lastUnclear(db, first, Math.min(end, upTo)),
    first === undefined ? 0 : lastUnrecorded(db, first, upTo),
  );
}
/** What an import brought says nothing of records, and not when it came: only
 * a save of one's own after it does. */
function lastImported(
  db: Database,
  { ordinals }: PlanLine,
  first: number | undefined,
  upTo: number,
): number {
  const imported = importedSaves(db),
    told = ordinals.filter((n) => n <= upTo),
    before = told.findLast((n) => first === undefined || n < first) ?? 0;
  return told.findLast((n) => n >= before && imported(n)) ?? 0;
}
/** Where the line is lost, by the log alone: what is taken out leaves a gap in
 * its numbers, and what was imported can be the plan's own. */
function lastUnclear(db: Database, first: number | undefined, upTo: number) {
  const before = Number(
    first === undefined
      ? upTo
      : (db
          .prepare(
            "SELECT max(ordinal) AS n FROM checkpoint_log WHERE ordinal < ?",
          )
          .get(first)!.n ?? 0),
  );
  const gap = db
    .prepare(
      "SELECT max(l.ordinal) - 1 AS n FROM checkpoint_log AS l WHERE l.ordinal > ?1 + 1 AND l.ordinal <= ?2 AND NOT EXISTS (SELECT 1 FROM checkpoint_log AS b WHERE b.ordinal = l.ordinal - 1)",
    )
    .get(before, upTo)!.n;
  const came = importedRanges(db).findLast(
    ([from, to]) => from <= upTo && to >= Math.max(1, before),
  );
  return Math.max(Number(gap ?? 0), Math.min(came?.[1] ?? 0, upTo));
}
/** A plan from before its changes were kept has records whose beginning is not
 * known, and saves without a word of what they changed. */
function lastUnrecorded(db: Database, first: number, upTo: number): number {
  const isThere = hasRecordHistory(db),
    begun = isThere
      ? db
          .prepare(
            "SELECT ordinal AS n FROM checkpoint_log WHERE checkpoint = (SELECT checkpoint FROM plan_record_history ORDER BY seq LIMIT 1)",
          )
          .get()?.n
      : undefined,
    last = begun === undefined ? upTo : Math.min(Number(begun) - 1, upTo);
  if (last < first || !hasPlanRecords(db)) return 0;
  const isUnknown = db
    .prepare(
      `SELECT 1 FROM plan_records AS r${isThere ? " WHERE NOT EXISTS (SELECT 1 FROM plan_record_history AS h WHERE h.id = r.id AND h.change = 'added')" : ""} LIMIT 1`,
    )
    .get();
  return isUnknown ? last : 0;
}
const hasPlanRecords = (db: Database) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_records'").get();
/** From when it is known: by the plan's own next save, not by an imported one
 * that has a time of its own. */
export function keptFrom(
  db: Database,
  { ordinals }: PlanLine,
  lost: number,
  upTo: number,
) {
  const own = ordinals.find((n) => n > lost && n <= upTo),
    { at } = db
      .prepare(
        `SELECT c.created AS at ${savesFrom} WHERE l.ordinal >= ? AND l.ordinal <= ? ORDER BY l.ordinal LIMIT 1`,
      )
      .get(own ?? lost + 1, upTo) ?? { at: undefined };
  return typeof at === "string" ? { keptFrom: at } : {};
}
