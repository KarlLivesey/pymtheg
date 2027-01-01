// SPDX-License-Identifier: MIT
/** Why something is not known, as data: of what, where, and what it is about.
 * What a person reads is made of it (reporting/open-sentence.ts). It decides
 * nothing: whether a result holds is asked of `outstandingObligations`. */
import type { Taken } from "./taken.js";

/** - unread: the file cannot be read there
 * - fault: what it uses, or it itself, is wrong there
 * - undecided: the design leaves open what happens there (`what`)
 * - cancel: what becomes of these (`held`, each with the ends that it can be
 *   brought to) when it is cancelled; where one has more than one end there is
 *   no `write`
 * - in-result: it is in a result that nothing is taken out of, and a handler
 *   can name only what was
 * - one-name: two different things have that name
 * - no-step: no single step leads from where one of them can be (`states`) to
 *   its end (`ends`)
 * - no-common-end: it has several ends, and none can be reached in one step
 *   from each state that it can be in (`states`)
 * - moved: who has it after a `move`
 * - handed-over: an operation does not say that it is done with it, however it
 *   ends, or not for these (`ends`); without `write` it has no
 *   words for its ends
 * - handed-open: that is not known of the flow that gets it
 * - handed-round: it comes back to a flow that is under way
 * - not-new: whether an operation gives a new one
 * - more: so many more places stop it beside those named (`number`), or that
 *   many at least (`atLeast`)
 * - noted: the checker's own sentence, which has no better words yet */
export type OpenKind =
  | "unread"
  | "fault"
  | "undecided"
  | "cancel"
  | "in-result"
  | "one-name"
  | "no-step"
  | "no-common-end"
  | "moved"
  | "handed-over"
  | "handed-open"
  | "handed-round"
  | "not-new"
  | "more"
  | "noted";
export type Open = Omit<Taken, "kind"> & {
  /** A reader can meet one of a later version. */
  readonly kind: OpenKind | (string & {});
  /** What is held when it is cancelled. */
  readonly held?: readonly {
    readonly name: string;
    readonly ends: readonly string[];
    readonly isList?: true;
  }[];
  /** The states that it can be in by then. */
  readonly states?: readonly string[];
  /** Steps that would do, if the design may have them: each of these lists by
   * itself. */
  readonly ways?: readonly (readonly string[])[];
  /** Of `moved`: the state in which an operation can take it, where it is still
   * in that. */
  readonly first?: string;
  readonly number?: number;
  readonly atLeast?: true;
  /** What one would write in the design to close it, if it is so. */
  readonly write?: string;
};
/** These, or the checker's own sentences: nothing is open without a word. */
export const orNoted = (
  open: readonly Open[],
  sentences: readonly string[],
): Open[] => (open.length ? [...open] : noted(sentences));
export const noted = (sentences: readonly string[]): Open[] =>
  sentences.map((what) => ({ kind: "noted", what }));
