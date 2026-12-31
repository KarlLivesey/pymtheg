// SPDX-License-Identifier: MIT
/** What of the plan rests on each document: the records connected with one of
 * its sections, as they stand now; and, as a question of its own, for how many
 * of them the section has changed since. The latter is what "Needs attention"
 * found (plan-causes.ts), which reads the design files as well: nothing is
 * compared here a second time, and nobody waits for it to see the records. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { ArchitectureAccess } from "../architecture/access.js";
import type { FolderRecords, RecordsAt } from "../shared/code-folder.js";
import { causeSorts } from "../shared/plan-list.js";
import { recordsOf, recordsPage } from "./plan-folder.js";
import type { PlanStanding } from "./plan-standing.js";
import {
  planList,
  type PlanListAsk,
  type PlanListSource,
} from "./service-plan-list.js";
import { revisionView } from "./service-revision-index.js";

/** Sections looked up together. */
const together = 500;

/** Keeps in `temp.sections` of which document each section is that something
 * in the plan is connected with; false without that revision. */
async function placeSections(
  architecture: ArchitectureAccess,
  db: Database,
  revision: string,
): Promise<boolean> {
  const read = await revisionView(architecture, revision);
  if (!read) return false;
  const { view } = read;
  db.exec(
    "CREATE TEMP TABLE IF NOT EXISTS sections (id TEXT PRIMARY KEY, path TEXT NOT NULL) WITHOUT ROWID; DELETE FROM temp.sections;",
  );
  const put = db.prepare("INSERT OR IGNORE INTO temp.sections VALUES (?, ?)");
  const page = db.prepare(
    `SELECT DISTINCT target FROM plan_record_links WHERE target > ? AND target >= 'heading:' AND target < 'heading;' ORDER BY target LIMIT ${together}`,
  );
  for (let after = ""; ; ) {
    const ids = page.all(after).map(({ target }) => String(target));
    for (const [id, found] of view.withIdMany(ids)) {
      const path = found.at(-1)?.document;
      if (path !== undefined) put.run(id, path);
    }
    if (ids.length < together) break;
    after = ids.at(-1)!;
  }
  return true;
}

/** The records that rest on each document. How they stand is up to date. */
export async function recordsOfDocuments(
  architecture: ArchitectureAccess,
  { store: { db } }: PlanStanding,
  revision: string,
): Promise<[path: string, records: FolderRecords][]> {
  if (!(await placeSections(architecture, db, revision))) return [];
  return [
    ...recordsOf(
      db,
      "SELECT DISTINCT s.path AS child, substr(l.source, 6) AS id FROM temp.sections AS s JOIN plan_record_links AS l ON l.target = s.id",
    ),
  ];
}

/** Those that rest on one document, a page of them. */
export async function recordsOfDocument(
  architecture: ArchitectureAccess,
  { store: { db } }: PlanStanding,
  revision: string,
  { path, offset }: { path: string; offset: number },
): Promise<RecordsAt> {
  if (!(await placeSections(architecture, db, revision)))
    return { total: 0, offset: 0, items: [] };
  return recordsPage(
    db,
    "SELECT DISTINCT '' AS child, substr(l.source, 6) AS id FROM temp.sections AS s JOIN plan_record_links AS l ON l.target = s.id WHERE s.path = :path",
    { path },
    offset,
  );
}

/** For how many of them a section changed since they were connected with it, or
 * since that was looked at; of the documents alone that have any. */
export async function changedUnderRecords(
  source: PlanListSource,
  designs: PlanListAsk["designs"],
  signal: AbortSignal,
): Promise<[path: string, changed: number][]> {
  // What needs attention is found, or stands from the last time it was asked.
  const attention = { view: "attention", offset: 0, limit: 1 } as const;
  const list = await planList(source, { ...attention, designs }, signal),
    { db } = source.standing.store;
  if (!list || !(await placeSections(source.architecture, db, list.revision)))
    return [];
  return db
    .prepare(
      "SELECT s.path, COUNT(DISTINCT c.id) AS n FROM temp.causes AS c JOIN temp.sections AS s ON s.id = c.cause WHERE c.sort = ? GROUP BY 1",
    )
    .all(causeSorts.indexOf("changed"))
    .map(({ path, n }) => [String(path), Number(n)]);
}
