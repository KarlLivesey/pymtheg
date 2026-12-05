// SPDX-License-Identifier: MIT
/** Records written while planning a version: a new record, a changed note or
 * title, and planned connections to other records, applied to the native
 * plan's items in the same checkpoint as the version change. */
import { newPlanItem } from "./planning.js";
import { parentLoops } from "./planning-integrity.js";
import { PlanVersionError } from "./plan-versions.js";
import { planItemSchema, type PlanItem } from "./schema.js";

export type ConnectionKind = PlanItem["links"][number]["kind"];
export interface PlanRecordInput {
  /** Record ID, `R1` (or `plan:R1`). */
  item: string;
  /** Required for a new record; renames an existing one. */
  title?: string | undefined;
  /** What the item is for (the record's detail); replaces the old note. */
  note?: string | undefined;
  /** Kind of a new record; default `requirement`. */
  kind?: PlanItem["kind"] | undefined;
  /** The record this one is part of (`R1` or `plan:R1`); null removes it. */
  parent?: string | null | undefined;
  /** Where it is meant to live in code and its intended name; replaces the
   * old one, and null removes it. */
  location?: PlanItem["location"] | null | undefined;
  /** The record's status, e.g. `accepted` to settle a decision or risk. */
  status?: PlanItem["status"] | undefined;
  /** Planned connections from this record, added to those it has. */
  connections?: { kind: ConnectionKind; to: string }[] | undefined;
}

const bare = (id: string) => id.replace(/^plan:/, "");

/** The plan's items with `inputs` applied. A connection target must be a
 * record already in the plan or one created by the same call. A connection
 * to a record in `headRevision` records that revision as the link's
 * baseline (as a Studio save does), so a later change to the target is
 * reported; a target created now has no earlier revision to compare with. */
export function planRecords(
  items: readonly PlanItem[],
  inputs: readonly PlanRecordInput[],
  headRevision: string,
): PlanItem[] {
  const next = structuredClone(items) as PlanItem[];
  const before = new Set(items.map((i) => i.id));
  const missingTitle = inputs
    .filter((i) => !before.has(bare(i.item)) && !i.title?.trim())
    .map((i) => bare(i.item));
  if (missingTitle.length)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${missingTitle.join(", ")}. Give a title to create it.`,
      missingTitle,
    );
  for (const input of inputs) {
    const id = bare(input.item);
    let record = next.find((i) => i.id === id);
    if (!record) {
      record = { ...newPlanItem(id), kind: input.kind ?? "requirement" };
      next.push(record);
    }
    if (input.title?.trim()) record.title = input.title.trim();
    if (input.note !== undefined) record.detail = input.note;
    if (input.parent === null) delete record.parent;
    else if (input.parent !== undefined)
      record.parent = "plan:" + bare(input.parent);
    if (input.location === null) delete record.location;
    else if (input.location !== undefined) record.location = input.location;
    if (input.status !== undefined) record.status = input.status;
  }
  const ids = new Set(next.map((i) => i.id));
  const unknown = inputs
    .flatMap((i) => [
      ...(i.connections ?? []).map((c) => c.to),
      ...(typeof i.parent === "string" ? [i.parent] : []),
    ])
    .map(bare)
    .filter((to) => !ids.has(to));
  if (unknown.length)
    throw new PlanVersionError(
      "item-not-found",
      `Connections or parents name no planning record ${[...new Set(unknown)].join(", ")}. Plan that record in the same call, or create it first.`,
      [...new Set(unknown)],
    );
  const looped = parentLoops(
    new Map(
      next.flatMap((i) =>
        i.parent ? [["plan:" + i.id, i.parent] as const] : [],
      ),
    ),
  );
  if (looped.length)
    throw new PlanVersionError(
      "invalid-input",
      `The record ${bare(looped[0]!)} would be part of itself through its parent. Choose a parent that is not the record or one of its parts.`,
      looped.map(bare),
    );
  for (const input of inputs) {
    const record = next.find((i) => i.id === bare(input.item))!;
    for (const c of input.connections ?? []) {
      const target = "plan:" + bare(c.to);
      if (
        target === "plan:" + record.id ||
        record.links.some((l) => l.kind === c.kind && l.target === target)
      )
        continue;
      record.links.push({ kind: c.kind, target });
      if (before.has(bare(c.to)) && headRevision)
        record.linkBaselines = {
          ...record.linkBaselines,
          [target]: headRevision,
        };
    }
  }
  for (const record of next) {
    const parsed = planItemSchema.safeParse(record);
    if (!parsed.success)
      throw new PlanVersionError(
        "invalid-input",
        `Planning record ${record.id} is not valid: ${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}.`,
        [record.id],
      );
  }
  return next;
}
