// SPDX-License-Identifier: MIT
/** The records of the plan that a version does not have: the condition, for a
 * search among them, and those that are still to do, for who adds some. */
import type { ArchitectureAccess } from "../architecture/access.js";
import { planOrder, recordCounts } from "../architecture/plan-records-read.js";
import { hasPlanVersionTables } from "../architecture/plan-versions-table.js";
import type { ArchitectureStore } from "../architecture/store.js";
import type { ArchitectureView } from "../architecture/view.js";
import type { FoundOutside } from "../shared/search-found.js";
import { checkStanding, type PlanStanding } from "./plan-standing.js";
import { doneStatuses } from "./service-plan-list.js";
import { planDocuments, repeatsRecordIds } from "./service-record-picker.js";
import { revisionView } from "./service-revision-index.js";

export interface Outside {
  /** Of a row of `plan_records`, by its name in the statement: it is a record
   * that adding by its ID would take, and the version does not have it. */
  has: (row: string) => string;
  /** What that asks for. */
  values: Record<string, string>;
}
/** Asked while the rows are those of `view`. */
export function outsideOf(
  store: ArchitectureStore,
  view: ArchitectureView,
  version: string,
): Outside & { order: (row: string) => string } {
  const native = [...planDocuments(store, view)],
    // Each counts where no ID is there twice, which is known already.
    counts = repeatsRecordIds(store.db, view)
      ? (row: string) => recordCounts(native, row)
      : () => "1",
    order = (row: string) => planOrder(native, row);
  // Nothing is in a version before the plan had one.
  if (!hasPlanVersionTables(store.db))
    return { has: counts, values: {}, order };
  return {
    has: (row) =>
      `${counts(row)} AND NOT EXISTS (SELECT 1 FROM plan_version_entries AS entry WHERE entry.version = :version AND entry.item = ${row}.id)`,
    values: { version },
    order,
  };
}

/** The most that are listed. */
const listed = 8;
/** Nobody adds these to a version. */
const isSettled = `standing.state IN (${[...doneStatuses, "superseded", "dropped"].map((state) => `'${state}'`).join(", ")})`;

/** The first of them in the plan's order that are not settled, as the plan's
 * list shows their states, and how many there are. */
export async function recordsOutside(
  architecture: ArchitectureAccess,
  standing: PlanStanding,
  version: string,
): Promise<FoundOutside> {
  const read = await revisionView(architecture);
  await checkStanding(standing, true);
  const { db } = standing.store;
  if (!read) return { items: [], more: false, total: 0, settled: 0 };
  const { has, values, order } = outsideOf(standing.store, read.view, version);
  const from = `FROM plan_records AS record JOIN temp.standing AS standing ON standing.id = record.id
    WHERE record.kind <> 'owner' AND ${has("record")}`;
  const { total, settled } = db
    .prepare(
      `SELECT count(*) FILTER (WHERE NOT ${isSettled}) AS total, count(*) FILTER (WHERE ${isSettled}) AS settled ${from}`,
    )
    .get(values)!;
  const items = db
    .prepare(
      `SELECT record.id, record.title, record.kind, standing.state ${from} AND NOT ${isSettled} ORDER BY ${order("record")} LIMIT ${listed}`,
    )
    .all(values)
    .map(({ id, title, kind, state }) => ({
      id: `plan:${String(id)}`,
      name: String(title),
      kind: String(kind),
      status: String(state),
      text: "",
    }));
  return {
    items,
    more: Number(total) > items.length,
    total: Number(total),
    settled: Number(settled),
  };
}
