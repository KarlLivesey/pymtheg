// SPDX-License-Identifier: MIT
/** What a count of work is put together from, as data beside its sum. What it
 * takes the design's word for stands with the result too (`takes`), made from
 * the same notes (analysis/cost-notes.ts). */
import type { Span } from "./identity.js";

/** What one operation says of its work in the unit that is counted, or a flow
 * of its own. */
export interface WorkPart {
  /** The operation or flow, by its ID. */
  of: string;
  /** What a flow adds itself, beside what it calls. */
  overhead?: true;
  span: Span;
  /** `nothing`: it names other units and not this one, and counts as none.
   * `timeout`: it is given up after this time at the latest. */
  says: "exact" | "upper" | "nothing" | "timeout";
  amount?: string;
}
/** A way of counting, and whose it is. */
export type WorkWay =
  /** The costliest of so many implementations counts. */
  | { way: "implementations"; of: string; number: number }
  /** What its `on cancel` does is added to all the rest. */
  | { way: "cancel"; of: string };
