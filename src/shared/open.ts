// SPDX-License-Identifier: MIT
/** Why something is not known, as data: of what, where, and what it is about.
 * What a person reads is made of it (reporting/open-sentence.ts). It decides
 * nothing: whether a result holds is asked of `outstandingObligations`. */
import type { Taken } from "./taken.js";

/** - unread: the file cannot be read there
 * - fault: what it uses, or it itself, is wrong there
 * - undecided: the design leaves open what happens there (`what`)
 * - more: so many more places stop it beside those named (`47`, or `47+` for
 *   that many at least)
 * - noted: the checker's own sentence, which has no better words yet */
export type OpenKind = "unread" | "fault" | "undecided" | "more" | "noted";
export type Open = Omit<Taken, "kind"> & {
  /** A reader can meet one of a later version. */
  readonly kind: OpenKind | (string & {});
};
/** These, or the checker's own sentences: nothing is open without a word. */
export const orNoted = (
  open: readonly Open[],
  sentences: readonly string[],
): Open[] => (open.length ? [...open] : noted(sentences));
export const noted = (sentences: readonly string[]): Open[] =>
  sentences.map((what) => ({ kind: "noted", what }));
