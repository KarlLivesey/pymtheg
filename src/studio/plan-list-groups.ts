// SPDX-License-Identifier: MIT
/** All records in the order of the open version: its groups as they were
 * planned, those in none, then the records that are not in it. Kept in
 * `temp.grouped` until how something stands is judged anew
 * (plan-standing.ts), so that a page of a large plan is read alone. */
import { openVersion } from "../architecture/plan-versions-table.js";
import type { PlanVersion } from "../architecture/plan-versions.js";
import type { PlanStanding } from "./plan-standing.js";

/** The version to go by, its order made; none is open without it. */
export function groupStanding(standing: PlanStanding): PlanVersion | undefined {
  const { db } = standing.store;
  const version = openVersion(db);
  if (!version) return undefined;
  if (standing.grouped === standing.basis) return version;
  standing.grouped = undefined;
  // `grp` is null for a record that is not in the version.
  db.exec(
    "CREATE TEMP TABLE IF NOT EXISTS grouped (place INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, grp TEXT); DELETE FROM temp.grouped",
  );
  db.prepare(
    `INSERT INTO temp.grouped (id, grp)
     SELECT 'plan:' || s.id, e.grp FROM temp.standing AS s
       LEFT JOIN plan_version_entries AS e ON e.version = ? AND e.item = s.id
       LEFT JOIN (SELECT grp, MIN(position) AS first FROM plan_version_entries WHERE version = ? GROUP BY grp) AS g ON g.grp = e.grp
      ORDER BY e.item IS NULL, e.grp = '', g.first, e.position, s.id`,
  ).run(version.id, version.id);
  standing.grouped = standing.basis;
  return version;
}
