// SPDX-License-Identifier: MIT
// How some records stand now, by the facts that the plan's list goes by: for
// who finds them otherwise, as the search and a version's table do.
import type { ArchitectureAccess } from "../architecture/access.js";
import type { SlateKind } from "../shared/plan-list.js";
import { driftAmong } from "./plan-drifted.js";
import type { PlanStanding } from "./plan-standing.js";
import { questionsBefore } from "./service-plan-list.js";
import { revisionView } from "./service-revision-index.js";

/** By their IDs (`plan:R1`); none of one that the plan does not have. */
export async function recordsStand(
  architecture: ArchitectureAccess,
  { store }: PlanStanding,
  ids: readonly string[],
): Promise<Record<string, SlateKind>> {
  const read = await revisionView(architecture, undefined);
  if (!read) return {};
  const { db } = store;
  const rows = db
    .prepare(
      "SELECT 'plan:' || id AS id, kind, state AS status FROM temp.standing WHERE id IN (SELECT substr(value, 6) FROM json_each(?))",
    )
    .all(JSON.stringify(ids))
    .map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      status: String(row.status),
    }));
  const before = questionsBefore(store, read.view, rows),
    drift = driftAmong(db, ids);
  return Object.fromEntries(
    rows.map(({ id, kind, status }) => {
      const waitsForAnswers = before.get(id)!;
      return [
        id,
        {
          state: status,
          kind,
          ...(drift.has(id) ? { drift: true as const } : {}),
          ...(waitsForAnswers.length ? { waitsForAnswers } : {}),
        },
      ];
    }),
  );
}
