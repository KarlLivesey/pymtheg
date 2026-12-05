// SPDX-License-Identifier: MIT
/** One source of truth for whether planned code exists: its code links.
 *
 * A record of a code kind (module, type, function, …) does not claim
 * progress in its own status. It keeps a design status (proposed, accepted
 * or superseded); whether it is built is read from its code links with the
 * same rules as plan versions (`plan-progress.ts`), outside any version.
 * Older plans that stored `in-progress`, `implemented` or `reviewed` on a
 * code item still read: that value is shown as the derived state instead. */
import { progressContext } from "./plan-progress.js";
import type { ItemLink } from "./plan-versions.js";
import type { PlanRecords } from "./plan-records-read.js";
import type { PlanItem, PlanKind } from "./schema.js";

export const codeKinds: ReadonlySet<string> = new Set<PlanKind>([
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
]);
/** Statuses a code item keeps itself; the rest are progress claims. */
export const keptCodeStatuses: ReadonlySet<string> = new Set([
  "proposed",
  "accepted",
  "superseded",
]);
/** A code item's status as shown: a superseded item stays superseded;
 * otherwise built, planned or unverified from its code links. */
export type CodeItemStatus = "built" | "planned" | "unverified" | "superseded";

/** Each code item's shown status among `items`, from its links and the
 * plan's satisfies and parent connections (read through `records`), one at
 * a time. Records of other kinds are skipped. */
export function* codeItemStatuses(
  records: PlanRecords,
  linksOf: (item: string) => readonly ItemLink[],
  items: Iterable<PlanItem>,
): Generator<[string, CodeItemStatus]> {
  const progress = progressContext(records, linksOf, () => undefined);
  for (const r of items)
    if (codeKinds.has(r.kind)) {
      const state = progress.state(r.id);
      yield [
        r.id,
        r.status === "superseded"
          ? "superseded"
          : state === "built" || state === "unverified"
            ? state
            : "planned",
      ];
    }
}

/** Why a status cannot be written on a record, or null. */
export function refusedStatus(kind: string, status: string): string | null {
  return codeKinds.has(kind) && !keptCodeStatuses.has(status)
    ? `A ${kind} is built when its code is linked (requirement_links add), not by its status. Set proposed, accepted or superseded.`
    : null;
}
