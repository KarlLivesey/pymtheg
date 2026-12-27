// SPDX-License-Identifier: MIT
/** Records written while planning a version: a new record; a changed title,
 * kind, note, acceptance, owner, parent or location; and planned connections
 * added or removed, applied to the native plan's items in the same
 * checkpoint as the version change. */
import { updateDecision } from "./decision-text.js";
import { newPlanItem } from "./planning.js";
import { functionDesignOf, type FunctionDesign } from "./function-design.js";
import { parentLoops } from "./planning-integrity.js";
import { refusedStatus } from "./plan-status.js";
import { changeTickets } from "./tickets.js";
import { PlanVersionError } from "./plan-versions.js";
import { canonicalPlanPath, planItemSchema, type PlanItem } from "./schema.js";

export type ConnectionKind = PlanItem["links"][number]["kind"];
export interface PlanRecordInput {
  /** Record ID, `R1` (or `plan:R1`). */
  item: string;
  /** Required for a new record; renames an existing one. */
  title?: string | undefined;
  /** What the item is for (the record's detail); replaces the old note. */
  note?: string | undefined;
  /** Kind of a new record (default `requirement`), or a changed kind. */
  kind?: PlanItem["kind"] | undefined;
  /** How we will know it is done; replaces the old text. */
  acceptance?: string | undefined;
  functionDesign?: FunctionDesign | null | undefined;
  owner?: string | undefined;
  /** The record this one is part of (`R1` or `plan:R1`); null removes it. */
  parent?: string | null | undefined;
  /** `parts`: only all its live parts build it, not its own code links or
   * satisfiers; null removes it. */
  requires?: "parts" | null | undefined;
  /** Where it is meant to live in code and its intended name; replaces the
   * old one, and null removes it. */
  location?: PlanItem["location"] | null | undefined;
  /** The record's status, e.g. `accepted` to settle a decision or risk. */
  status?: PlanItem["status"] | undefined;
  /** Planned connections from this record, added to those it has. */
  connections?: { kind: ConnectionKind; to: string }[] | undefined;
  /** Planned connections from this record, removed. Each must exist. */
  disconnect?: { kind: ConnectionKind; to: string }[] | undefined;
  /** Tickets it is about, by name, added to those it has. */
  tickets?: string[] | undefined;
  /** Tickets taken off it. Each must be on it. */
  dropTickets?: string[] | undefined;
  /** The heading this record is planned from (its identity, `heading:…`):
   * a `supports` link to it (plan-from-document.ts). */
  heading?: string | undefined;
  /** A record made from that heading: what it last gave the record. */
  fromHeading?: PlanItem["fromHeading"] | undefined;
  /** The record's ID before this change (`R1`): it is renamed to `item`,
   * and connections and parents naming it follow. */
  renameFrom?: string | undefined;
}

/** A record under its new ID, listing the ID it leaves (`previousIds`):
 * a finished version keeps the record under the ID it had then. */
export const renamedRecord = (record: PlanItem, to: string): PlanItem => ({
  ...record,
  id: to,
  previousIds: [
    ...(record.previousIds ?? []).filter((id) => id !== to),
    record.id,
  ],
});

/** Whether an input changes the record itself rather than only planning it
 * (its group, code links and expected entry are the version's). */
const changesRecord = (input: PlanRecordInput) =>
  input.title !== undefined ||
  input.note !== undefined ||
  input.kind !== undefined ||
  input.acceptance !== undefined ||
  input.functionDesign !== undefined ||
  input.owner !== undefined ||
  input.parent !== undefined ||
  input.requires !== undefined ||
  input.location !== undefined ||
  input.status !== undefined ||
  !!input.connections?.length ||
  !!input.disconnect?.length ||
  !!input.tickets?.length ||
  !!input.dropTickets?.length ||
  input.heading !== undefined ||
  input.fromHeading !== undefined ||
  input.renameFrom !== undefined;

/** The plan being changed: its records, each copied before its first
 * change (`own`), so records a change leaves alone stay the objects the plan
 * was read as; and each ID's first position. */
interface Changing {
  next: PlanItem[];
  at: Map<string, number>;
  own: (index: number) => PlanItem;
}

/** Record `from` renamed to `to`: the record, and every connection, parent
 * and link baseline that names it. */
function renameRecord(plan: Changing, from: string, to: string) {
  const index = plan.at.get(from);
  if (index === undefined || plan.at.has(to))
    throw new PlanVersionError(
      "invalid-input",
      index !== undefined
        ? `Cannot rename ${from} to ${to}: ${to} is already a record; nothing was saved.`
        : `Cannot rename ${from} to ${to}: there is no record ${from}; nothing was saved.`,
      [from, to],
    );
  const record = plan.own(index);
  Object.assign(record, renamedRecord(record, to));
  // Another definition of `from` (a plan with a repeated ID) is found
  // under it from now on.
  const again = plan.next.findIndex((i) => i.id === from);
  if (again < 0) plan.at.delete(from);
  else plan.at.set(from, again);
  plan.at.set(to, index);
  const [old, now] = ["plan:" + from, "plan:" + to];
  plan.next.forEach((named, i) => {
    if (
      !named.links.some((l) => l.target === old) &&
      named.parent !== old &&
      named.linkBaselines?.[old] === undefined
    )
      return;
    const item = plan.own(i);
    for (const link of item.links) if (link.target === old) link.target = now;
    if (item.parent === old) item.parent = now;
    if (item.linkBaselines?.[old] !== undefined) {
      const { [old]: baseline, ...rest } = item.linkBaselines;
      item.linkBaselines = { ...rest, [now]: baseline! };
    }
  });
}

const bare = (id: string) => id.replace(/^plan:/, "");

/** The plan's items with `inputs` applied. A connection target must be a
 * record already in the plan or one created by the same call. A connection
 * to a record in `headRevision` records that revision as the link's
 * baseline (as a Studio save does), so a later change to the target is
 * reported; a target created now has no earlier revision to compare with. */
export function planRecords(
  items: readonly PlanItem[],
  allInputs: readonly PlanRecordInput[],
  headRevision: string,
  /** The imported plan documents defining an ID the native plan does not
   * (`PlanRecords.definedIn` without the native plan); none by default. */
  elsewhere: (id: string) => readonly string[] = () => [],
  /** When `items` are part of the plan: the records outside them that its
   * records reach through their parents (`plan:ID`, with its parent and its
   * position in the whole plan), and each item's position there. */
  part?: {
    parentsOutside: ReadonlyMap<string, { parent: string; position: number }>;
    positionOf: (index: number) => number;
  },
): PlanItem[] {
  // Only the records this change edits are copied: a plan of many records
  // is not copied whole for each change.
  const next = [...items];
  const at = new Map<string, number>();
  next.forEach((item, i) => {
    if (!at.has(item.id)) at.set(item.id, i);
  });
  const owned = new Set<number>();
  const own = (index: number) => {
    if (!owned.has(index)) {
      next[index] = structuredClone(next[index]!);
      owned.add(index);
    }
    return next[index]!;
  };
  const plan: Changing = { next, at, own };
  for (const input of allInputs)
    if (input.renameFrom)
      renameRecord(plan, bare(input.renameFrom), bare(input.item));
  // A record an imported plan document defines is planned under its own ID
  // and read there: never copied into the native plan, which would shadow
  // it, and never edited here.
  const native = new Set(at.keys());
  const imported = (id: string) => {
    const documents = native.has(id) ? [] : elsewhere(id);
    if (documents.length > 1)
      throw new PlanVersionError(
        "invalid-input",
        `${id} is defined in ${documents.length} imported plan documents (${documents.join(", ")}), so it names no one record; nothing was saved. Remove or rename it in all but one of them.`,
        [id],
      );
    return documents[0];
  };
  const inputs = allInputs.filter((input) => {
    const id = bare(input.item);
    const document = imported(id);
    if (document === undefined) return true;
    if (changesRecord(input))
      throw new PlanVersionError(
        "invalid-input",
        `${id} is defined in ${document}, an imported plan document; nothing was saved. Change it there (Studio edits it in place), or at its source and import again; planning it into a version needs only its ID.`,
        [id],
      );
    return false;
  });
  const before = new Set(at.keys());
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
    const index = at.get(id);
    // Planning a record into a version alone leaves the record as it is.
    if (index !== undefined && !changesRecord(input)) continue;
    let record: PlanItem;
    if (index === undefined) {
      record = newPlanItem(id);
      next.push(record);
      at.set(id, next.length - 1);
      owned.add(next.length - 1);
    } else record = own(index);
    if (input.kind) record.kind = input.kind;
    if (input.title?.trim()) record.title = input.title.trim();
    if (input.note !== undefined) record.detail = input.note;
    if (input.acceptance !== undefined) record.acceptance = input.acceptance;
    if (input.functionDesign !== undefined) {
      if (record.functionDesign !== undefined && !functionDesignOf(record))
        throw new PlanVersionError(
          "invalid-input",
          `${id} already uses functionDesign for other data. Nothing was saved.`,
          [id],
        );
      if (input.functionDesign === null) delete record.functionDesign;
      else record.functionDesign = input.functionDesign;
    }
    changeTickets(record, input.tickets, input.dropTickets);
    if (input.owner?.trim()) record.owner = input.owner.trim();
    if (input.fromHeading) record.fromHeading = input.fromHeading;
    for (const gone of input.disconnect ?? []) {
      const target = "plan:" + bare(gone.to);
      const at = record.links.findIndex(
        (l) => l.kind === gone.kind && l.target === target,
      );
      if (at < 0)
        throw new PlanVersionError(
          "invalid-input",
          `${id} has no ${gone.kind} connection to ${bare(gone.to)}; nothing was saved.`,
          [id],
        );
      record.links.splice(at, 1);
      if (
        record.linkBaselines?.[target] &&
        !record.links.some((l) => l.target === target)
      ) {
        const rest = { ...record.linkBaselines };
        delete rest[target];
        record.linkBaselines = rest;
      }
    }
    if (input.parent === null) delete record.parent;
    else if (input.parent !== undefined)
      record.parent = "plan:" + bare(input.parent);
    if (input.requires === null) delete record.requires;
    else if (input.requires !== undefined) record.requires = input.requires;
    if (input.location === null) delete record.location;
    else if (input.location !== undefined)
      record.location =
        input.location.path === undefined
          ? input.location
          : { ...input.location, path: canonicalPlanPath(input.location.path) };
    if (input.status !== undefined) {
      const refused = refusedStatus(record.kind, input.status);
      if (refused) throw new PlanVersionError("invalid-input", refused, [id]);
      record.status = input.status;
    }
  }
  const unknown = inputs
    .flatMap((i) => [
      ...(i.connections ?? []).map((c) => c.to),
      ...(typeof i.parent === "string" ? [i.parent] : []),
    ])
    .map(bare)
    .filter((to) => !at.has(to) && imported(to) === undefined);
  if (unknown.length)
    throw new PlanVersionError(
      "item-not-found",
      `Connections or parents name no planning record ${[...new Set(unknown)].join(", ")}. Plan that record in the same call, or create it first.`,
      [...new Set(unknown)],
    );
  // Every record's parent, in plan order (with those outside a part read).
  const placed: [number, string, string][] = next.flatMap((i, index) =>
    i.parent
      ? [
          [part ? part.positionOf(index) : index, "plan:" + i.id, i.parent] as [
            number,
            string,
            string,
          ],
        ]
      : [],
  );
  for (const [id, { parent, position }] of part?.parentsOutside ?? [])
    placed.push([position, id, parent]);
  if (part) placed.sort((a, b) => a[0] - b[0]);
  const parents = new Map<string, string>();
  for (const [, id, parent] of placed) parents.set(id, parent);
  const looped = parentLoops(parents);
  if (looped.length)
    throw new PlanVersionError(
      "invalid-input",
      `The record ${bare(looped[0]!)} would be part of itself through its parent. Choose a parent that is not the record or one of its parts.`,
      looped.map(bare),
    );
  for (const input of inputs) {
    if (!input.heading && !input.connections?.length) continue;
    const record = own(at.get(bare(input.item))!);
    if (
      input.heading &&
      !record.links.some(
        (l) => l.kind === "supports" && l.target === input.heading,
      )
    ) {
      record.links.push({ kind: "supports", target: input.heading });
      if (headRevision)
        record.linkBaselines = {
          ...record.linkBaselines,
          [input.heading]: headRevision,
        };
    }
    for (const c of input.connections ?? []) {
      const target = "plan:" + bare(c.to);
      if (target === "plan:" + record.id)
        throw new PlanVersionError(
          "invalid-input",
          `${record.id} cannot have a ${c.kind} connection to itself; nothing was saved. Connect it to another record.`,
          [record.id],
        );
      if (record.links.some((l) => l.kind === c.kind && l.target === target))
        continue;
      record.links.push({ kind: c.kind, target });
      if (
        (before.has(bare(c.to)) || imported(bare(c.to)) !== undefined) &&
        headRevision
      )
        record.linkBaselines = {
          ...record.linkBaselines,
          [target]: headRevision,
        };
    }
  }
  // Records read from the plan were valid; the changed ones are checked.
  for (const index of owned) {
    const record = next[index]!;
    updateDecision(items[index], record, headRevision);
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
