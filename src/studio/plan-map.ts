// SPDX-License-Identifier: MIT
/** The whole plan as a map: a course for each group of the open version, for
 * each record with parts, and for what is in neither; and what goes with one
 * record. Read from the records as they were judged for the list
 * (plan-standing.ts), in SQL: what is kept in memory is what is sent, and a
 * plan too large to send is counted, with the records that hold it together
 * named. */
import type { DatabaseSync as Database } from "node:sqlite";
import { isBuiltKnown } from "../architecture/plan-code.js";
import { readFresh } from "../architecture/plan-rows.js";
import {
  hasPlanVersionTables,
  openVersion,
} from "../architecture/plan-versions-table.js";
import { storeActiveRevisionId } from "../architecture/store.js";
import { waitsForTarget } from "../architecture/waiting-kinds.js";
import {
  tieKinds,
  type CourseOf,
  type MapCourse,
  type MapSlate,
  type MapTie,
  type MapTies,
  type PlanMap,
} from "../shared/plan-map.js";
import { StudioError } from "./errors.js";
import { driftColumn, joinDrift } from "./plan-drifted.js";
import type { PlanStanding } from "./plan-standing.js";
import { groupsOf, recordNode } from "./record-groups.js";
import { counting, kindOf } from "./plan-roof.js";
import { doneStatuses, questionsAskedBefore } from "./service-plan-list.js";

const slatesAtMost = 1500;
const coursesAtMost = 60;
/** Of each course of a plan with more. */
const bestTied = 12;
const tiesAtMost = 60;

const listed = (names: readonly string[]) =>
  names.map((name) => `'${name}'`).join();

/** Before the record whose parts are in the open version. */
const inOpen = "open:";

/** The tables the map is laid in. */
const tables = ["records", "links", "entries", "groups", "once", "tied", "laid"]
  .map((name) => `DROP TABLE IF EXISTS temp.map_${name}`)
  .join(";");
/** Takes from the plan what the map is laid from: no more, as a save waits
 * for as long as the plan is read. */
function copyPlan(db: Database, version: string | undefined) {
  db.exec(
    `${tables};
     CREATE TEMP TABLE map_records AS SELECT document, position, id, kind, title, parent, status FROM plan_records;
     CREATE TEMP TABLE map_links AS SELECT source, target, kind FROM plan_record_links;
     CREATE TEMP TABLE map_entries (item TEXT PRIMARY KEY, grp TEXT, place INTEGER) WITHOUT ROWID;`,
  );
  if (version !== undefined)
    db.prepare(
      "INSERT INTO temp.map_entries SELECT item, grp, position FROM plan_version_entries WHERE version = ?",
    ).run(version);
}
/** Every record with its course, how it stands, and how many others it goes
 * with, of those that are there once. What was dropped from the version is of
 * its parts again, or loose. One of two with the same ID stands as it says
 * itself: nothing else is known to be about it. */
function layRecords(db: Database) {
  db.exec(
    `CREATE INDEX temp.map_records_id ON map_records (id);
     CREATE INDEX temp.map_records_parent ON map_records (parent);
     CREATE TEMP TABLE map_groups (document TEXT, position INTEGER, grp TEXT, PRIMARY KEY (document, position)) WITHOUT ROWID;
     INSERT OR IGNORE INTO temp.map_groups ${groupsOf("temp.map_records")};
     CREATE TEMP TABLE map_once (id TEXT PRIMARY KEY) WITHOUT ROWID;
     INSERT INTO temp.map_once SELECT 'plan:' || id FROM temp.map_records GROUP BY id HAVING COUNT(*) = 1;
     CREATE TEMP TABLE map_tied (id TEXT, other TEXT, kind TEXT, out INTEGER);
     INSERT INTO temp.map_tied SELECT l.source, l.target, l.kind, 1 FROM temp.map_links AS l
       JOIN temp.map_once AS a ON a.id = l.source JOIN temp.map_once AS b ON b.id = l.target WHERE l.source <> l.target;
     INSERT INTO temp.map_tied SELECT 'plan:' || r.id, r.parent, 'part of', 1 FROM temp.map_records AS r
       JOIN temp.map_once AS a ON a.id = 'plan:' || r.id JOIN temp.map_once AS b ON b.id = r.parent;
     INSERT INTO temp.map_tied SELECT other, id, kind, 0 FROM temp.map_tied;
     CREATE INDEX temp.map_tied_id ON map_tied (id, other);
     CREATE TEMP TABLE map_laid AS
     SELECT r.id, r.title, r.document, r.position, e.place,
       CASE WHEN e.grp <> '' THEN 'group:' || e.grp
         WHEN g.grp <> '' THEN IIF(e.item IS NULL, '', '${inOpen}') || g.grp
         WHEN e.item IS NOT NULL THEN 'ungrouped' ELSE 'loose' END AS course,
       COALESCE(s.state, p.state, r.status, '') AS state, r.kind,
       ${driftColumn}, NULL AS asks,
       CASE WHEN e.item IS NULL THEN COALESCE(s.state, r.status, '') IN (${listed(doneStatuses)})
         ELSE p.state IN (${counting("done")}) END AS done,
       IFNULL(n.ties, 0) AS ties,
       u.id IS NULL AS twice
     FROM temp.map_records AS r
     JOIN temp.map_groups AS g ON g.document = r.document AND g.position = r.position
     LEFT JOIN temp.map_once AS u ON u.id = 'plan:' || r.id
     LEFT JOIN temp.progressed AS p ON p.item = substr(u.id, 6) AND p.state NOT IN (${counting("gone")})
     LEFT JOIN temp.map_entries AS e ON e.item = p.item
     LEFT JOIN (SELECT id, COUNT(DISTINCT other) AS ties FROM temp.map_tied GROUP BY id) AS n ON n.id = u.id
     LEFT JOIN temp.standing AS s ON s.id = substr(u.id, 6)
     ${joinDrift("u.id")};
     CREATE INDEX temp.map_laid_id ON map_laid (id);`,
  );
  layQuestions(db);
}
/** Writes to each record the questions it waits for, as the list tells them.
 * Asked for those alone that can have any: what is done waits for none. */
function layQuestions(db: Database) {
  const needed = `SELECT t.id, t.other FROM temp.map_tied AS t
    JOIN temp.map_laid AS q ON q.id = substr(t.other, 6) AND q.kind = 'question'
    WHERE t.out = 1 AND t.kind = 'depends-on'`;
  const own = db.prepare(`${needed} AND t.id = ? ORDER BY t.rowid`);
  const rows = db
    .prepare(
      `SELECT 'plan:' || id AS id, kind, state FROM temp.map_laid
       WHERE NOT twice AND state NOT IN (${listed(doneStatuses)}) AND (kind = 'question'
         OR 'plan:' || id IN (SELECT id FROM temp.ordered WHERE asks <> '[]')
         OR 'plan:' || id IN (SELECT id FROM (${needed})))`,
    )
    .all()
    .map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      status: String(row.state),
    }));
  const keep = db.prepare("UPDATE temp.map_laid SET asks = ? WHERE id = ?");
  for (const [id, asks] of questionsAskedBefore(db, rows, (id) =>
    own.all(id).map((row) => String(row.other).slice(5)),
  ))
    if (asks.length) keep.run(JSON.stringify(asks), id.slice(5));
}

type Row = Record<string, unknown>;
const slateOf = (row: Row): MapSlate => ({
  id: recordNode(
    String(row.id),
    String(row.document),
    Number(row.position),
    !!row.twice,
  ),
  title: String(row.title),
  ties: Number(row.ties),
  ...kindOf(row),
  ...(row.twice ? { conflict: true as const } : {}),
});
const inPlansOrder = "ORDER BY place IS NULL, place, document, position";

/** Brings `temp.map_laid`, the records, and `temp.map_tied`, their
 * connections, up to date. Both stay for the next question until something
 * they were laid from is another. */
function lay(standing: PlanStanding) {
  const { store } = standing,
    { db } = store;
  const laying = readFresh(db, (isFresh) => {
    if (!isFresh)
      throw new StudioError(409, "The plan's index is out of date.");
    const version = versionOpen(db)?.id;
    const from = JSON.stringify([
      storeActiveRevisionId(store),
      standing.mark,
      standing.ordered,
      standing.checked?.found,
      version,
    ]);
    if (standing.laid === from) return true;
    // Whatever ends this before its end leaves nothing to go on from.
    standing.laid = undefined;
    copyPlan(db, version);
    return from;
  });
  if (laying === true) return db;
  layRecords(db);
  standing.laid = laying;
  return db;
}
const versionOpen = (db: Database) =>
  hasPlanVersionTables(db) ? (openVersion(db) ?? undefined) : undefined;

/** Before the first record. */
export const emptyMap: PlanMap = { courses: [], others: 0, total: 0 };

/** The courses in their order: the version's groups as it has them and what is
 * in it without one, then what has parts, then the rest. */
function coursesOf(db: Database): Omit<MapCourse, "slates" | "counts">[] {
  const titleOf = db.prepare(
    "SELECT title FROM temp.map_laid WHERE id = ? LIMIT 1",
  );
  return db
    .prepare(
      "SELECT course, COUNT(*) AS n, SUM(done) AS done FROM temp.map_laid GROUP BY course ORDER BY course = 'loose', MIN(place) IS NULL, course = 'ungrouped', MIN(place), MIN(document), MIN(position)",
    )
    .all()
    .map((row) => {
      const id = String(row.course),
        of: CourseOf = id.startsWith("group:")
          ? "group"
          : id === "loose" || id === "ungrouped"
            ? id
            : "part",
        isOpen = of === "group" || of === "ungrouped" || id.startsWith(inOpen),
        record =
          of === "part" ? id.slice(isOpen ? inOpen.length : 0) : undefined;
      return {
        id,
        of,
        ...(isOpen ? { isOpen } : {}),
        ...(record === undefined ? {} : { record }),
        name:
          of === "group"
            ? id.slice(6)
            : record !== undefined
              ? String(titleOf.get(record.slice(5))?.title ?? record.slice(5))
              : "",
        total: Number(row.n),
        done: Number(row.done),
      };
    });
}

export function planMap(standing: PlanStanding): PlanMap {
  const db = lay(standing),
    version = versionOpen(db);
  const all = coursesOf(db),
    total = all.reduce((n, course) => n + course.total, 0);
  const courses = new Map(
    all
      .slice(0, coursesAtMost)
      .map((course): [string, MapCourse] => [
        course.id,
        { ...course, counts: [], slates: [] },
      ]),
  );
  for (const row of db
    .prepare(
      "SELECT course, state, kind, drift, asks, COUNT(*) AS n FROM temp.map_laid GROUP BY 1, 2, 3, 4, 5",
    )
    .iterate())
    courses
      .get(String(row.course))
      ?.counts.push({ ...kindOf(row), count: Number(row.n) });
  const named =
    total <= slatesAtMost
      ? "SELECT * FROM temp.map_laid"
      : `SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY course ORDER BY ties DESC, document, position) AS best FROM temp.map_laid WHERE ties > 1) WHERE best <= ${bestTied}`;
  for (const row of db.prepare(`${named} ${inPlansOrder}`).iterate())
    courses.get(String(row.course))?.slates.push(slateOf(row));
  return {
    ...(version ? { version: { id: version.id, title: version.title } } : {}),
    courses: [...courses.values()],
    others: all.length - courses.size,
    total,
    ...(isBuiltKnown(db, standing.codeRead)
      ? {}
      : { builtUnknown: true as const }),
    ...(standing.checked?.failed ? { unread: standing.checked.failed } : {}),
  };
}

const waits = `kind IN (${listed([...waitsForTarget])})`;
const isTieKind = (how: unknown) => tieKinds.find((kind) => kind === how)!;

/** What goes with one record: with each other one in one way, the closest. */
export function mapTies(standing: PlanStanding, id: string): MapTies {
  const db = lay(standing);
  const own = db
    .prepare("SELECT * FROM temp.map_laid WHERE id = ? LIMIT 2")
    .all(id.slice(5));
  if (own.length !== 1)
    throw new StudioError(404, "This record is missing, or there twice.");
  const rows = db
    .prepare(
      `SELECT * FROM (
           SELECT l.*, t.how, COUNT(*) OVER (PARTITION BY t.how) AS n,
             ROW_NUMBER() OVER (PARTITION BY t.how ORDER BY l.place IS NULL, l.place, l.document, l.position) AS nth
           FROM (SELECT other, CASE WHEN MAX(out = 1 AND ${waits}) THEN 'needs'
               WHEN MAX(out = 0 AND ${waits}) THEN 'neededBy'
               WHEN MAX(kind <> 'part of') THEN 'linked' ELSE 'family' END AS how
             FROM temp.map_tied WHERE id = ? GROUP BY other) AS t
           JOIN temp.map_laid AS l ON l.id = substr(t.other, 6) AND NOT l.twice)
         WHERE nth <= ${tiesAtMost} ${inPlansOrder}`,
    )
    .all(id);
  const counts = { needs: 0, neededBy: 0, linked: 0, family: 0 };
  const ties = rows.map((row): MapTie => {
    const how = isTieKind(row.how);
    counts[how] = Number(row.n);
    return { ...slateOf(row), course: String(row.course), how };
  });
  const course = String(own[0]!.course),
    there = new Set([course, ...ties.map((tie) => tie.course)]);
  return {
    id,
    title: String(own[0]!.title),
    course,
    own: kindOf(own[0]!),
    ties,
    counts,
    courses: coursesOf(db).filter((one) => there.has(one.id)),
  };
}
