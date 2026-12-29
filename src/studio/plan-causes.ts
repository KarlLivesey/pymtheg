// SPDX-License-Identifier: MIT
/** What needs attention by its causes, for Home: one record that changed is
 * one line, however many rest on it. Every issue is written to the database
 * as the attention list walks them (`temp.causes`) and grouped there, so that
 * a large plan costs no more to hold than a small one. */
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
  "dropped-target": "dropped",
};
/** Empties the table and gives what writes an issue to it: its sort, by its
 * place among them, and what it comes from, which is the record that changed or was dropped,
 * or it is a cause of its own. */
export function causesKeeper(db: DatabaseSync) {
  db.exec(
    "CREATE TEMP TABLE IF NOT EXISTS causes (place INTEGER PRIMARY KEY, sort INTEGER NOT NULL, cause TEXT NOT NULL, id TEXT NOT NULL, rank INTEGER NOT NULL, brief TEXT NOT NULL); DELETE FROM temp.causes;",
  );
  const keep = db.prepare(
    "INSERT INTO temp.causes VALUES (NULL, ?, ?, ?, ?, ?)",
  );
  return ({ id, kind, target }: WorkIssue, rank: number, brief: string) => {
    const sort = sorts[kind] ?? "other";
    const cause =
      (sort === "changed" || sort === "dropped") && target ? target : id;
    keep.run(causeSorts.indexOf(sort), cause, id, rank, brief);
  };
}

export function attentionCauses(
  db: DatabaseSync,
  most: number,
): AttentionCauses {
  // A question has a place of its own on Home. The ID and the words are those
  // of the worst: SQLite takes them from the row that MIN is of. The first of
  // each sort comes before a second of any: three of one kind would hide that
  // there is another, and so the first rows also have every sort's count.
  const rows = db
    .prepare(
      `WITH caused AS (
        SELECT c.sort, c.cause, c.id, c.brief, COUNT(DISTINCT c.id) AS n,
          COUNT(DISTINCT c.brief) - 1 AS more, MIN((c.rank << 40) + c.place) AS first
        FROM temp.causes AS c LEFT JOIN temp.standing AS s ON s.id = substr(c.id, 6)
        WHERE IFNULL(s.kind, '') <> 'question' GROUP BY c.sort, c.cause),
      turned AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY sort ORDER BY n DESC, first) AS turn,
          COUNT(*) OVER (PARTITION BY sort) AS among FROM caused)
      SELECT t.*,
        (SELECT r.title FROM plan_records AS r WHERE r.id = substr(t.id, 6) LIMIT 1) AS title
      FROM (SELECT * FROM turned ORDER BY turn, sort LIMIT ?) AS t ORDER BY t.turn, t.sort`,
    )
    .all(Math.max(most, causeSorts.length));
  const counts: AttentionCauses["counts"] = {};
  for (const row of rows)
    counts[causeSorts[Number(row.sort)]!] = Number(row.among);
  const lines = rows
    .slice(0, most)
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
