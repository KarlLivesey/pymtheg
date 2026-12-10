// SPDX-License-Identifier: MIT
/** The work issues a planning record's own facts decide, and which records
 * need more than those facts: the one rule the open-work walk (work.ts)
 * lists issues by and a document's work summary (plan-rows.ts) counts
 * them by, so the two agree. */
import { codeKinds } from "./plan-status.js";
import type { PlanListing } from "./plan-entity.js";

/** What the walk reads of a record before anything else. */
export type WorkFactsOf = Pick<PlanListing, "kind" | "status"> & {
  planning: NonNullable<PlanListing["planning"]>;
};

/** The kinds of issue a record's own kind, status, acceptance and evidence
 * decide, in the order the walk lists them for one record. */
export const factKinds = [
  "missing-criteria",
  "missing-evidence",
  "open-decision",
] as const;
export type FactKind = (typeof factKinds)[number];
export const factMessages: Record<FactKind, string> = {
  "missing-criteria": "Describe an observable acceptance check.",
  "missing-evidence": "This recorded status has no supporting evidence.",
  "open-decision": "This decision or risk is still open.",
};

/** The issues `record`'s own facts decide, in the walk's order. */
export function factIssues(record: WorkFactsOf): FactKind[] {
  const plan = record.planning;
  const found: FactKind[] = [];
  if (["requirement", "test"].includes(record.kind) && !plan.hasAcceptance)
    found.push("missing-criteria");
  if (
    ["implemented", "reviewed"].includes(record.status) &&
    !plan.hasEvidence &&
    // A code item's progress is its code links, not a recorded claim.
    !codeKinds.has(record.kind)
  )
    found.push("missing-evidence");
  if (
    ["decision", "risk"].includes(record.kind) &&
    ["proposed", "in-progress"].includes(record.status)
  )
    found.push("open-decision");
  return found;
}

/** Whether a record's own links are compared (with its evidence, a link
 * review or the revision they were added in): they are read only then,
 * unless the plan has a forked import, which compares every record's. */
export const comparesOwnLinks = (plan: WorkFactsOf["planning"]) =>
  plan.hasEvidence ||
  !!plan.linkReviewRevision ||
  !!plan.originRevision ||
  Object.keys(plan.linkBaselines ?? {}).length > 0;

/** Whether `record`'s issues need more than its own facts: a question
 * (answered by what satisfies it) or a record whose links are compared.
 * Every other record's issues are `factIssues`. */
export const walkedForWork = (record: WorkFactsOf) =>
  (record.kind === "question" && record.status !== "superseded") ||
  comparesOwnLinks(record.planning);
