// SPDX-License-Identifier: MIT
import type { DrawnEdge } from "./CodeGraphCanvas";

export type WeightedTie = { edge: DrawnEdge; weight: number };

export const weightOf = (edge: DrawnEdge) =>
  Object.values(edge.kinds).reduce((t, n) => t + n, 0);

/** Stable sorting keeps earlier ties first at the cutoff. */
export function keepStrongest(ties: WeightedTie[], limit: number) {
  ties.sort((a, b) => b.weight - a.weight);
  if (ties.length > limit) ties.length = limit;
}

/** Rank in batches. A discarded tie already has `limit` stronger or earlier
 * ties ahead of it. Return the weight for the caller's other counts. */
export function addTie(ties: WeightedTie[], edge: DrawnEdge, limit: number) {
  const weight = weightOf(edge);
  ties.push({ edge, weight });
  if (ties.length === 2 * limit) keepStrongest(ties, limit);
  return weight;
}
