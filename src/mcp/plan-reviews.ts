// SPDX-License-Identifier: MIT
/** `plan_versions` `review`: design review gates (architecture/review-gate.ts)
 * read and changed over MCP. */
import { z } from "zod";
import {
  changeReview,
  removeReview,
  reviewScore,
  reviewStatus,
} from "../architecture/review-gate-store.js";
import type { GateStatus } from "../architecture/review-gate.js";
import { textPage } from "../shared/text-pages.js";

const gate = z.string().min(1).max(60);
const gateHash = z.string().length(64);
const useImportedCopy = z
  .boolean()
  .optional()
  .describe(
    "Set true to review the stored design despite a local original changing since import.",
  );
const record = z.string().min(1).max(120);
const name = z.string().min(1).max(120);

export const reviewInputSchema = z
  .discriminatedUnion("op", [
    z.object({ op: z.literal("status"), gate: gate.optional() }).strict(),
    z
      .object({
        op: z.literal("detail"),
        revision: z.string().min(1).max(128),
        path: z.string().min(1).max(4096),
        target: record,
        index: z.union([z.number().int().nonnegative(), z.literal("decision")]),
      })
      .strict(),
    z
      .object({
        op: z.literal("define"),
        gate,
        expectedGateHash: gateHash.nullable().optional(),
        title: z.string().max(240).optional(),
        targets: z.array(record).min(1).max(10000),
        criteria: z
          .array(
            z
              .object({
                id: z.string().min(1).max(60),
                title: z.string().min(1).max(240),
                max: z.number().int().min(1).max(1000),
              })
              .strict(),
          )
          .min(1)
          .max(50),
        threshold: z.number().int().min(0),
        targetThresholds: z.record(record, z.number().int().min(0)).optional(),
        reviewers: z.number().int().min(1).max(20),
        inputs: z.array(z.string().min(1).max(4096)).min(1).max(4096),
      })
      .strict(),
    z
      .object({
        op: z.literal("freeze"),
        gate,
        expectedGateHash: gateHash.optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal("remove"),
        gate,
        expectedGateHash: gateHash.optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal("score"),
        useImportedCopy,
        gate,
        target: record,
        reviewer: name,
        points: z.record(z.string().min(1).max(60), z.number().int().min(0)),
        evidence: z.string().max(10000).optional(),
        /** The round the score was made in, from the status read before it:
         * a score of an earlier round is refused. */
        round: z.number().int().min(1),
        expectedFrozenAt: z.string().max(120).optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal("reconcile"),
        useImportedCopy,
        gate,
        target: record,
        total: z.number().int().min(0),
        reason: z.string().min(1).max(10000),
        by: name,
        expectedRevision: z.string().min(1).max(128).optional(),
      })
      .strict(),
  ])
  .describe(
    "review: {op: status, gate?} | {op: detail, revision, path (gate path from status), target, index (zero-based in totals for points and evidence, or decision for who reconciled and why)} (continue at top-level offset=nextOffset) | {op: define, gate, targets, criteria: [{id, title, max}], threshold, targetThresholds?, reviewers, inputs, title?, expectedGateHash? (gateHash from status to edit, null to create only)} | {op: freeze, gate, expectedGateHash? (gateHash from status)} | {op: remove, gate, expectedGateHash? (gateHash from status)} | {op: score, gate, target, reviewer, points: {criterion: n}, evidence?, round (the gate's round when you read it), expectedFrozenAt? (its frozenAt), useImportedCopy?} | {op: reconcile, gate, target, total, reason, by, expectedRevision? (revision from review status), useImportedCopy?}",
  );
export type ReviewInput = z.infer<typeof reviewInputSchema>;

export const isReviewRead = (review: ReviewInput) =>
  review.op === "status" || review.op === "detail";

/** A gate's status with one page of its targets. */
const paged = (status: GateStatus, offset: number, limit: number) => ({
  ...status,
  items: status.items.slice(offset, offset + limit),
  itemsTotal: status.items.length,
  offset,
  nextOffset: offset + limit < status.items.length ? offset + limit : null,
});

export async function reviewAnswer(
  {
    source,
    ...options
  }: {
    root: string;
    signal?: AbortSignal;
    /** What a change says of who made it. */
    source: string;
  },
  review: ReviewInput,
  page: { offset: number; limit: number },
): Promise<Record<string, unknown>> {
  if (review.op === "status") {
    const { gates, revision } = await reviewStatus({
      ...options,
      checkSources: true,
      ...(review.gate ? { gate: review.gate } : {}),
    });
    return {
      revision,
      gates: gates.map((g) => paged(g, page.offset, page.limit)),
      next: gates.length
        ? "inputCurrent checks shared documents. When targetsFrozen is true, targetChanged marks individual records that no longer count. Older rounds check documents only. inputSources follows inputs (null for native documents). sourceState checks a target’s imported plan. For changed originals, refresh or set useImportedCopy when scoring or reconciling."
        : "No review gates yet: define one (review op define) with its targets, criteria, threshold, reviewers and the documents under review.",
    };
  }
  if (review.op === "detail") {
    const detail = await reviewScore({ ...options, ...review });
    if (detail.changed !== undefined)
      return {
        changed: true,
        next: "Read review status again before requesting details.",
      };
    // Both structured and escaped text copies must fit the MCP response.
    const { text, ...position } = textPage(
      detail.by !== undefined ? detail.reason : detail.evidence,
      page.offset,
      1024,
    );
    return detail.by !== undefined
      ? { by: detail.by, reason: text, ...position }
      : { points: detail.points, evidence: text, ...position };
  }
  if (review.op === "remove")
    return {
      ...(await removeReview({
        ...options,
        source,
        id: review.gate,
        expectedGateHash: review.expectedGateHash,
      })),
      next: "The gate is removed; its rounds and scores stay in the design history.",
    };
  const { gate: id, ...rest } = review;
  const status = await changeReview({
    ...options,
    source,
    change: { ...rest, id },
  });
  return { gate: paged(status, page.offset, page.limit), next: status.next };
}
