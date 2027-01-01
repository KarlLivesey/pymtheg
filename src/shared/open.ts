// SPDX-License-Identifier: MIT
/** Why something is not known, as data: of what, where, and what it is about.
 * What a person reads is made of it (reporting/open-sentence.ts). It decides
 * nothing: whether a result holds is asked of `outstandingObligations`. */
import type { Taken } from "./taken.js";

/** - unread: the file cannot be read there
 * - fault: what it uses, or it itself, is wrong there
 * - undecided: the design leaves open what happens there (`what`)
 * - cancel: what becomes of these (`what`) when it is cancelled
 * - settled-before: one of them can be in its end by then, and nothing leads
 *   from there
 * - moved: who has it after a `move`
 * - handed-over: an operation does not say that it is done with it, however it
 *   ends, or not for these ends (`f on (Cancelled)`)
 * - handed-open: that is not known of the flow that gets it
 * - handed-round: it comes back to a flow that is under way
 * - not-new: whether an operation gives a new one
 * - more: so many more places stop it beside those named (`47`, or `47+` for
 *   that many at least)
 * - noted: the checker's own sentence, which has no better words yet */
export type OpenKind =
  | "unread"
  | "fault"
  | "undecided"
  | "cancel"
  | "settled-before"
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
