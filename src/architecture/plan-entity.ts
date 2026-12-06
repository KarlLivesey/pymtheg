// SPDX-License-Identifier: MIT
/** The one projection of a planning record into an architecture entity.
 * The index (`indexPlan`) and the planning-record rows reader
 * (`plan-entities.ts`) both use it, so both give the same entity. */
import { hash } from "../shared/identity.js";
import { recordText } from "./model-build.js";
import type { ArchitectureEntity, PlanItem } from "./schema.js";

/** Plan fields that record reviews or baselines, not what the record says. */
export const reviewBookkeeping = new Set([
  "linkReviewRevision",
  "linkBaselines",
  "sourceRoots",
  "sourceExpectations",
  "sourceHashes",
  "sourceReviewSnapshot",
  "sourceSelectionSnapshot",
  "sourceSelections",
  "sourceReviewSelection",
]);

/** The entity of one planning record at `items[position]` of `path`. */
export function planEntity(
  item: PlanItem,
  path: string,
  position: number,
  visit: () => void = () => {},
): ArchitectureEntity {
  return {
    id: "plan:" + item.id,
    key: item.title,
    name: item.title,
    kind: item.kind,
    owner: item.owner,
    status: item.status,
    summary: item.detail,
    planning: {
      hasAcceptance: !!item.acceptance.trim(),
      hasEvidence: !!item.evidence.trim(),
      evidenceRevision: item.evidenceRevision,
      ...(item.originRevision ? { originRevision: item.originRevision } : {}),
      ...(item.linkReviewRevision
        ? { linkReviewRevision: item.linkReviewRevision }
        : {}),
      ...(item.linkBaselines && Object.keys(item.linkBaselines).length
        ? { linkBaselines: { ...item.linkBaselines } }
        : {}),
    },
    contentHash: hash(JSON.stringify(item)),
    // Link change detection ignores review and baseline bookkeeping.
    relationshipHash: hash(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(item).filter(([key]) => !reviewBookkeeping.has(key)),
        ),
      ),
    ),
    searchText: recordText(item, visit),
    document: path,
    pointer: ["items", position],
    identity: "declared",
  };
}
