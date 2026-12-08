// SPDX-License-Identifier: MIT
/** Whether a planned item is done, for every kind of planning record.
 *
 * - A record whose status is `superseded` counts as dropped.
 * - A decision, risk, actor or external system is settled by its status:
 *   `accepted`, `implemented` or `reviewed` (a risk mitigated or accepted).
 *   Code does not settle it, so it is `accepted`, never `built`.
 * - Any other item is built by its code links (`codeProgress`: a link whose
 *   code is new or changed since the item entered the version), or
 * - through the records that `satisfies` it or its parts (records whose
 *   `parent` is it): built when a satisfier is built or every part that was
 *   not dropped is built; else accepted when a satisfier is accepted or every
 *   such part is built or accepted. Built through either wins.
 * `built` therefore always rests on code somewhere.
 * An item that entered the version with code already counts only the
 * satisfiers and parts planned in the same version, so planning it again
 * is not done by earlier work.
 * Each rule is generic over kinds and links; none names a record. */
import type { PlanRecords } from "./plan-records-read.js";
import type {
  EntryProgressState,
  ItemLink,
  PlanVersionEntry,
} from "./plan-versions.js";

export const settledStatuses: ReadonlySet<string> = new Set([
  "accepted",
  "implemented",
  "reviewed",
]);
// Records that code never builds: what they describe is outside the project
// or is a choice, so their status settles them.
const statusSettled = new Set(["decision", "risk", "actor", "external-system"]);
/** A record its own status settles: one of those kinds, accepted,
 * implemented or reviewed. Any other record is settled only by what
 * builds it (`progressContext`). */
export const settledByStatus = (record: { kind: string; status: string }) =>
  statusSettled.has(record.kind) && settledStatuses.has(record.status);

/** The code-link rule alone: built needs a present link whose code differs
 * from the baseline (or no baseline); a link the graph cannot confirm makes
 * it unverified. */
export function codeProgress(
  baseline: PlanVersionEntry["baseline"] | undefined,
  links: readonly ItemLink[],
): "planned" | "built" | "unverified" {
  if (!links.length) return "planned";
  if (links.some((l) => !["ok", "changed", "moved"].includes(l.state)))
    return "unverified";
  // Compared with the code as it was when the item entered the version, not
  // with what the link recorded: a link still "changed" from an earlier
  // version is not new work.
  return links.some((l) => !baseline || baseline[l.id] !== l.fingerprint)
    ? "built"
    : "planned";
}

export interface ProgressContext {
  /** One item's progress in the version being read. Only the records looked
   * up through `satisfies` or parts are remembered, so streaming a version's
   * entries keeps no per-entry state. */
  state: (item: string) => EntryProgressState;
}

/** A context over the plan's records, their code links and the entries of
 * one version. Records not in the version are judged by the same rules
 * with no baseline. */
export function progressContext(
  records: Pick<PlanRecords, "record" | "satisfiersOf" | "partsOf">,
  linksOf: (item: string) => readonly ItemLink[],
  entryOf: (item: string) => PlanVersionEntry | undefined,
): ProgressContext {
  const memo = new Map<string, EntryProgressState>();
  const visiting = new Set<string>();
  /** Items a cycle met while they were still being judged. */
  const assumed: string[] = [];
  const remembered = (item: string): EntryProgressState => {
    const known = memo.get(item);
    if (known) return known;
    // A cycle through satisfies or parts proves nothing: planned.
    if (visiting.has(item)) {
      assumed.push(item);
      return "planned";
    }
    visiting.add(item);
    const from = assumed.length;
    try {
      const result = judge(item);
      // An answer that assumed an item still being judged further out may
      // be too low until that item is known: kept only once it is final
      // (built, which no assumption could raise), or when every item it
      // assumed was this one or judged within it.
      visiting.delete(item);
      if (
        result === "built" ||
        assumed.slice(from).every((other) => !visiting.has(other))
      )
        memo.set(item, result);
      return result;
    } finally {
      visiting.delete(item);
    }
  };
  const judge = (item: string): EntryProgressState => {
    const entry = entryOf(item);
    if (entry?.state === "dropped" || entry?.state === "carried")
      return entry.state;
    const record = records.record(item);
    // A finished version's outcome. One stored as built before `accepted`
    // existed, for a record its status settles, reads as accepted.
    if (entry?.state === "accepted") return "accepted";
    if (entry?.state === "built")
      return record &&
        statusSettled.has(record.kind) &&
        !(entry.links ?? []).length
        ? "accepted"
        : "built";
    // A superseded record has been replaced: it is no longer to be built,
    // so it counts as dropped (another record carries the work).
    if (record?.status === "superseded") return "dropped";
    if (record && statusSettled.has(record.kind))
      return settledStatuses.has(record.status) ? "accepted" : "planned";
    const code = codeProgress(entry?.baseline, linksOf(item));
    if (code !== "planned") return code;
    // An item that entered the version with code already (a baseline) is
    // new work: only satisfiers and parts planned in this version count.
    // An item with no code yet counts whatever already satisfies or makes it.
    const counted = (ids: readonly string[]) =>
      entry?.baseline ? ids.filter((id) => entryOf(id) !== undefined) : ids;
    // Built by code through either route wins over accepted through either.
    const by = counted(records.satisfiersOf(item)).map(remembered);
    const live = counted(records.partsOf(item))
      .map(remembered)
      .filter((p) => p !== "dropped");
    const parts = (done: (p: EntryProgressState) => boolean) =>
      live.length > 0 && live.every(done);
    if (by.includes("built") || parts((p) => p === "built")) return "built";
    if (
      by.includes("accepted") ||
      parts((p) => p === "built" || p === "accepted")
    )
      return "accepted";
    return "planned";
  };
  return {
    state: (item) => {
      if (visiting.has(item)) return "planned";
      visiting.add(item);
      try {
        return memo.get(item) ?? judge(item);
      } finally {
        visiting.delete(item);
      }
    },
  };
}
