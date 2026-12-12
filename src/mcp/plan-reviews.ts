// SPDX-License-Identifier: MIT
/** `plan_versions` `review`: design review gates (architecture/review-gate.ts)
 * read and changed over MCP. */
import { z } from "zod";
import {
  changeReview,
  removeReview,
  reviewStatus,
} from "../architecture/review-gate-store.js";
import type { GateStatus } from "../architecture/review-gate.js";

const gate = z.string().min(1).max(60);
const record = z.string().min(1).max(120);
const name = z.string().min(1).max(120);

export const reviewInputSchema = z
  .discriminatedUnion("op", [
    z.object({ op: z.literal("status"), gate: gate.optional() }).strict(),
    z
      .object({
        op: z.literal("define"),
        gate,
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
    z.object({ op: z.literal("freeze"), gate }).strict(),
    z.object({ op: z.literal("remove"), gate }).strict(),
    z
      .object({
        op: z.literal("score"),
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
    "review: {op: status, gate?} | {op: define, gate, targets, criteria: [{id, title, max}], threshold, targetThresholds?, reviewers, inputs, title?} | {op: freeze, gate} | {op: remove, gate} | {op: score, gate, target, reviewer, points: {criterion: n}, evidence?, round (the gate's round when you read it), expectedFrozenAt? (its frozenAt)} | {op: reconcile, gate, target, total, reason, by, expectedRevision? (revision from review status)}",
  );
export type ReviewInput = z.infer<typeof reviewInputSchema>;

/** A gate's status with one page of its targets. */
const paged = (status: GateStatus, offset: number, limit: number) => ({
  ...status,
  items: status.items.slice(offset, offset + limit),
  itemsTotal: status.items.length,
  offset,
  nextOffset: offset + limit < status.items.length ? offset + limit : null,
});

export async function reviewAnswer(
  options: { root: string; signal?: AbortSignal },
  review: ReviewInput,
  page: { offset: number; limit: number },
): Promise<Record<string, unknown>> {
  if (review.op === "status") {
    const { gates, revision } = await reviewStatus({
      ...options,
      ...(review.gate ? { gate: review.gate } : {}),
    });
    return {
      revision,
      gates: gates.map((g) => paged(g, page.offset, page.limit)),
      next: gates.length
        ? "Each gate's accepted counts only targets accepted in its current round of a design that has not changed since it was frozen."
        : "No review gates yet: define one (review op define) with its targets, criteria, threshold, reviewers and the documents under review.",
    };
  }
  const source = "Saved over MCP (plan_versions)";
  if (review.op === "remove")
    return {
      ...(await removeReview({ ...options, source, id: review.gate })),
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
