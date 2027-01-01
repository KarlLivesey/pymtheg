// SPDX-License-Identifier: MIT
/** What a result takes for granted, and what its check leaves out, as data: who
 * says it, what, and where. What a person reads is made of it
 * (reporting/taken-sentence.ts). */
import type { Span } from "./identity.js";

/** What can be taken for granted. `of` ends, does, gives or keeps it:
 * - outcomes: it ends only in these ways (`ends`), or always answers
 * - effects: it does only this outside, or nothing
 * - answers: what it gives is so
 * - cost: it counts as so much (`amount`, `quality`) of a unit (`what`)
 * - cost-not-named: it does not name this unit, and counts as none of it
 * - timeout: it is given up after this time at the latest
 * - rounds: a loop of it goes round at most so often
 * - overhead: itself, beside what it calls, it counts as so much of a unit
 * - settles: it is done with what it is given, however it ends, or where it
 *   ends in these ways (`ends`)
 * - gives-back: it leaves what it only borrows in the state it was in
 * - creates: what it gives is new each time, and its receiver's
 * - protocol: it keeps to this machine
 * - same-answers: it answers the same for the same
 * - callers: whoever calls it keeps to this
 * - event-whole: it happens as a whole, or each event of a machine does
 * - fair, progress, time-steps: how a machine's events come
 * - scenario: a sentence that a person gave with the run */
export type TakenKind =
  | "outcomes"
  | "effects"
  | "answers"
  | "cost"
  | "cost-not-named"
  | "timeout"
  | "rounds"
  | "overhead"
  | "settles"
  | "gives-back"
  | "creates"
  | "protocol"
  | "same-answers"
  | "callers"
  | "event-whole"
  | "fair"
  | "progress"
  | "time-steps"
  | "scenario";
export interface Taken {
  /** A reader can meet one of a later version: it has the rest to go by. */
  readonly kind: TakenKind | (string & {});
  /** The declaration, by its ID. */
  readonly of?: string;
  /** Where the design says it. */
  readonly span?: Span;
  /** What, as the design writes it: one name or one text, never several. */
  readonly what?: string;
  /** The ways it can end that this is said of, as the design names them. */
  readonly ends?: readonly string[];
  /** All that it does outside. */
  readonly effects?: readonly string[];
  /** Of a unit (`what`): how much, and whether exactly so or at most. */
  readonly amount?: string;
  readonly quality?: "exact" | "upper";
}
/** What a check does not look at: two at the same time, whether anything ever
 * gets done, other values than these. */
export interface Limit {
  readonly kind:
    | "one-instance"
    | "safety-only"
    | "fixed-parameters"
    | "chosen-scope"
    | "nothing-asked"
    | (string & {});
  /** Those with chosen values. */
  readonly names?: readonly string[];
  /** The sizes that a machine was given. */
  readonly sizes?: readonly { readonly name: string; readonly value: string }[];
}
