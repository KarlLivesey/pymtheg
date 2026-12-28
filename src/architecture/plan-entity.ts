// SPDX-License-Identifier: MIT
/** The one projection of a planning record into an architecture entity.
 * The index (`indexPlan`) and the planning-record rows reader
 * (`plan-entities.ts`) both use it, so both give the same entity. */
import { hash } from "../shared/identity.js";
import { recordText } from "./model-build.js";
import type { ArchitectureEntity, FrozenEntity, PlanItem } from "./schema.js";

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
  "fromHeading",
  "previousIds",
]);

/** Plan fields that say where a record is in its life, not what it says.
 * A code link reviews what its record says, so its reviewed hash leaves them
 * out: accepting a decision, or naming a ticket, does not ask for its links to
 * be reviewed. */
export const lifecycleFields = new Set([
  "status",
  "previousDecision",
  "tickets",
]);
/** What is no change of a record for those that are linked to it. */
const notCompared = new Set([...reviewBookkeeping, "tickets"]);

/** A record's hash over everything it says (the entity's `contentHash`). */
export const contentHash = (item: PlanItem): string =>
  hash(JSON.stringify(item));

/** A record's hash as a code link reviews it (see lifecycleFields). */
export const reviewHash = (item: PlanItem): string => {
  // Its own fields in their order, but the lifecycle ones.
  const said: Record<string, unknown> = {};
  for (const key in item)
    if (Object.hasOwn(item, key) && !lifecycleFields.has(key))
      said[key] = (item as Record<string, unknown>)[key];
  return hash(JSON.stringify(said));
};

/** A record's hash as link change detection reads it: without its review
 * and baseline bookkeeping, and its tickets. With none of those fields of its own, that is
 * the same text as the whole record's, so its `content` hash is it. */
function relationshipHash(item: PlanItem, content: string): string {
  let bookkeeping = false;
  for (const key of notCompared)
    if (Object.hasOwn(item, key)) {
      bookkeeping = true;
      break;
    }
  if (!bookkeeping) return content;
  return hash(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(item).filter(([key]) => !notCompared.has(key)),
      ),
    ),
  );
}

/** What a question says of its answers. */
const answerFields = new Set(["asked", "answers", "status"]);
/** For a question, its relationship hash without its answers: somebody
 * answered, and that is no change of what is linked to it. Evidence reads the
 * whole: what was tried can have been tried for another answer. */
function linkHash(item: PlanItem): string | undefined {
  if (item.kind !== "question") return undefined;
  const said = Object.entries(item).filter(
    ([key]) => !notCompared.has(key) && !answerFields.has(key),
  );
  return hash(JSON.stringify(Object.fromEntries(said)));
}

/** The earlier revisions a planning record names: its evidence's (when it
 * has evidence), the one its links were reviewed or made against, and each
 * link's baseline. */
export const namedRevisions = (
  e: Pick<ArchitectureEntity, "planning">,
): string[] => [
  ...new Set([
    ...(e.planning?.hasEvidence && e.planning.evidenceRevision
      ? [e.planning.evidenceRevision]
      : []),
    ...(e.planning?.linkReviewRevision || e.planning?.originRevision
      ? [e.planning.linkReviewRevision || e.planning.originRevision!]
      : []),
    ...Object.values(e.planning?.linkBaselines ?? {}),
  ]),
];

/** The hash a code link records as reviewed for a record. */
export const linkReviewHash = (record: FrozenEntity): string =>
  record.reviewHash ?? record.contentHash;

/** Whether a link's reviewed hash still matches its record: the review hash,
 * or the full content hash that links recorded before lifecycle fields were
 * left out (a link is not flagged by an upgrade). */
export const reviewStillHolds = (
  reviewed: string,
  record: FrozenEntity,
): boolean =>
  reviewed === linkReviewHash(record) || reviewed === record.contentHash;

/** What a planning record's entity reads off the record itself: every
 * field of `planEntity` but its hashes and search text. A pass that reads
 * only these (a record picker) need not make the rest. */
export type PlanListing = Omit<
  ArchitectureEntity,
  "contentHash" | "reviewHash" | "relationshipHash" | "linkHash" | "searchText"
>;

/** `planEntity`'s fields read off the record (`PlanListing`). */
export function planListing(
  item: PlanItem,
  path: string,
  position: number,
): PlanListing {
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
    document: path,
    pointer: ["items", position],
    identity: "declared",
  };
}

/** A listing with the record's content hash: what a comparison of two
 * revisions reads (a record changed when its content hash did). */
export type PlanContentListing = PlanListing &
  Pick<ArchitectureEntity, "contentHash">;

/** `planListing` with the record's content hash, as `planEntity` makes it. */
export function planContentListing(
  item: PlanItem,
  path: string,
  position: number,
): PlanContentListing {
  return {
    ...planListing(item, path, position),
    contentHash: contentHash(item),
  };
}

/** A listing with the record's search text: what the record browser reads,
 * matching a query against the text (`ArchitectureEntity.searchText`). */
export type SearchListing = PlanListing &
  Pick<ArchitectureEntity, "searchText">;

/** `planListing` with the record's search text, as `planEntity` makes it. */
export function planSearchListing(
  item: PlanItem,
  path: string,
  position: number,
): SearchListing {
  return {
    ...planListing(item, path, position),
    searchText: recordText(item, () => {}),
  };
}

/** The entity of one planning record at `items[position]` of `path`: its
 * content listing (`planContentListing`) with its other hashes and search
 * text, in the index's field order. */
export function planEntity(
  item: PlanItem,
  path: string,
  position: number,
  visit: () => void = () => {},
): ArchitectureEntity {
  // One literal of every field, in the index's order: an index holds one
  // entity per record, and an object made by spreading another keeps the
  // fields added after the spread in a store of their own.
  const listing = planListing(item, path, position);
  const content = contentHash(item);
  const entity: ArchitectureEntity = {
    id: listing.id,
    key: listing.key,
    name: listing.name,
    kind: listing.kind,
    owner: listing.owner,
    status: listing.status,
    summary: listing.summary,
    planning: listing.planning,
    contentHash: content,
    reviewHash: reviewHash(item),
    relationshipHash: relationshipHash(item, content),
    searchText: recordText(item, visit),
    document: listing.document,
    pointer: listing.pointer,
    identity: listing.identity,
  };
  const compared = linkHash(item);
  if (compared) entity.linkHash = compared;
  return entity;
}
