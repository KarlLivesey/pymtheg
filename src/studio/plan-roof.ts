// SPDX-License-Identifier: MIT
/** The open version as a roof: a course for each group, a slate for each
 * record. Counted from the records as they were judged for the list
 * (plan-standing.ts), so that a large plan is no more to read than a small
 * one: only where each record can be told apart are they named. */
import { openVersion } from "../architecture/plan-versions-table.js";
import type {
  PlanCourse,
  PlanRoof,
  SlateCount,
  SlateKind,
} from "../shared/plan-list.js";
import type { EntryProgressState } from "../architecture/plan-versions.js";
import type { PlanStanding } from "./plan-standing.js";

/** With more in one group they are not named, but counted. */
const namedAtMost = 120;
const coursesAtMost = 8;
/** What the version counts a record as. What is in it no longer, or was left
 * out of it, has no slate. */
const countedAs: Record<EntryProgressState, "done" | "to-do" | "gone"> = {
  built: "done",
  accepted: "done",
  planned: "to-do",
  unverified: "to-do",
  dropped: "gone",
  carried: "gone",
  disabled: "gone",
};
/** Those states as SQL lists them. */
export const counting = (as: "done" | "gone") =>
  Object.entries(countedAs)
    .filter(([, one]) => one === as)
    .map(([state]) => `'${state}'`)
    .join();
const entries = `FROM plan_version_entries AS e
  JOIN temp.progressed AS p ON p.item = e.item
  LEFT JOIN temp.standing AS s ON s.id = e.item
  LEFT JOIN temp.trouble AS t ON t.id = 'plan:' || e.item AND t.drift = 1
  LEFT JOIN temp.ordered AS o ON o.id = 'plan:' || e.item
  WHERE e.version = ? AND p.state NOT IN (${counting("gone")})`;
const kinds =
  "IFNULL(s.state, p.state) AS state, IFNULL(s.kind, '') AS kind, t.id IS NOT NULL AS drift, o.asks AS asks";
const kindOf = (row: Record<string, unknown>): SlateKind => ({
  state: String(row.state),
  kind: String(row.kind),
  ...(row.drift ? { drift: true as const } : {}),
  ...(typeof row.asks === "string" && row.asks !== "[]"
    ? { waitsForAnswers: JSON.parse(row.asks) as string[] }
    : {}),
});

export function planRoof({
  store: { db },
}: PlanStanding): PlanRoof | undefined {
  const version = openVersion(db)?.id;
  if (version === undefined) return undefined;
  const all = new Map<string, Required<PlanCourse> & { place: number }>();
  const whole = new Map<string, SlateCount>();
  const counted = db
    .prepare(
      `SELECT e.grp, MIN(e.position) AS place, COUNT(*) AS n, SUM(p.state IN (${counting("done")})) AS done, ${kinds} ${entries} GROUP BY e.grp, 5, 6, 7, 8`,
    )
    .iterate(version);
  for (const row of counted) {
    const name = String(row.grp),
      count = Number(row.n),
      kind = kindOf(row),
      // The records in no group come last, whatever waits there.
      place = name ? Number(row.place) : Infinity;
    let course = all.get(name);
    if (!course)
      all.set(
        name,
        (course = { name, place, total: 0, done: 0, counts: [], slates: [] }),
      );
    course.place = Math.min(course.place, place);
    course.total += count;
    course.done += Number(row.done);
    course.counts.push({ ...kind, count });
    const key = JSON.stringify(kind),
      sum = whole.get(key);
    if (sum) sum.count += count;
    else whole.set(key, { ...kind, count });
  }
  if (!all.size) return undefined;
  // Those with most to do, in the plan's order.
  const shown = [...all.values()]
    .toSorted((a, b) => b.total - b.done - (a.total - a.done))
    .slice(0, coursesAtMost)
    .toSorted((a, b) => a.place - b.place);
  const isNamed = shown.every(({ total }) => total <= namedAtMost);
  if (isNamed) {
    const named = db
      .prepare(
        `SELECT e.grp, e.item, (SELECT r.title FROM plan_records AS r WHERE r.id = e.item LIMIT 1) AS title, ${kinds} ${entries} AND e.grp IN (${shown.map(() => "?").join()}) ORDER BY e.position, e.item`,
      )
      .iterate(version, ...shown.map(({ name }) => name));
    for (const row of named)
      all.get(String(row.grp))!.slates.push({
        id: "plan:" + String(row.item),
        title: String(row.title ?? row.item),
        ...kindOf(row),
      });
  }
  return {
    courses: shown.map(({ name, total, done: laid, counts, slates }) => ({
      name,
      total,
      done: laid,
      counts,
      ...(isNamed ? { slates } : {}),
    })),
    others: all.size - shown.length,
    counts: [...whole.values()],
  };
}
