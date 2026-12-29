// SPDX-License-Identifier: MIT
/** What needs attention by its causes, for Home: one record that changed is
 * one line, however many rest on it. Grouped by the database from what the
 * attention list keeps (`temp.wrong`), so that a large plan costs no more to
 * hold than a small one. */
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { workIssueSchema } from "../architecture/schema.js";
import {
  causeSorts,
  type AttentionCauses,
  type CauseSort,
} from "../shared/plan-list.js";

type WorkIssue = Pick<
  z.infer<typeof workIssueSchema>,
  "id" | "kind" | "target"
>;
const sorts: Partial<Record<WorkIssue["kind"], CauseSort>> = {
  "open-decision": "undecided",
  "open-question": "undecided",
  "broken-link": "broken",
  "unresolved-type": "broken",
  "linked-code": "differs",
  "plan-drift": "differs",
  "changed-target": "changed",
  "moved-target": "changed",
  "retitled-target": "changed",
};
/** Its sort, by its place among them, and what it comes from: the record that
 * changed, or it is a cause of its own. */
export function causeOf({ id, kind, target }: WorkIssue) {
  const sort = sorts[kind] ?? "other";
  return {
    sort: causeSorts.indexOf(sort),
    cause: sort === "changed" && target ? target : id,
  };
}

export function attentionCauses(
  db: DatabaseSync,
  most: number,
): AttentionCauses {
  // A question has a place of its own on Home.
  const grouped = `WITH caused AS (
    SELECT w.sort, w.cause, COUNT(*) AS n, MIN(w.place) AS place
    FROM temp.wrong AS w LEFT JOIN temp.standing AS s ON s.id = substr(w.id, 6)
    WHERE IFNULL(s.kind, '') <> 'question' GROUP BY w.sort, w.cause)`;
  const counts: AttentionCauses["counts"] = {};
  for (const row of db
    .prepare(`${grouped} SELECT sort, COUNT(*) AS n FROM caused GROUP BY sort`)
    .iterate())
    counts[causeSorts[Number(row.sort)]!] = Number(row.n);
  // The first of each sort before a second of any: three of one kind would
  // hide that there is another.
  const lines = db
    .prepare(
      `${grouped}, turned AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY sort ORDER BY n DESC, place) AS turn FROM caused)
      SELECT c.sort, c.cause, c.n, w.id, w.brief, w.more,
        (SELECT r.title FROM plan_records AS r WHERE r.id = substr(w.id, 6) LIMIT 1) AS title
      FROM turned AS c JOIN temp.wrong AS w ON w.place = c.place
      ORDER BY c.turn, c.sort LIMIT ?`,
    )
    .all(most)
    .toSorted((a, b) => Number(a.sort) - Number(b.sort))
    .map((row) => {
      const id = String(row.id),
        cause = String(row.cause),
        resting = Number(row.n);
      return {
        // One looks at what changed, where that is a record itself.
        id: resting > 1 && cause.startsWith("plan:") ? cause : id,
        name: String(row.title ?? id.replace(/^plan:/, "")),
        brief: String(row.brief),
        more: Number(row.more),
        resting,
      };
    });
  return { lines, counts };
}
