// SPDX-License-Identifier: MIT
// How a record stands, as Studio shows it: one of eight marks, a plain word and
// a tone. The words are said here and nowhere else, and what is known of a
// record is put together by one rule (`howItStands`). It reads nothing: who asks
// has the facts.

import type { SlateKind } from "./plan-list.js";

export type Mark =
  | "proposed"
  | "planned"
  | "unchecked"
  | "built"
  | "accepted"
  | "drifted"
  | "dropped"
  | "waits";

export interface ShownState {
  mark: Mark;
  word: string;
  /** Good, or worth a look; else quiet. */
  tone: "good" | "look" | "";
}

const shown = (
  mark: Mark,
  word: string,
  tone: ShownState["tone"] = "",
): ShownState => ({ mark, word, tone });

/** What a design says of itself only by being one. */
const fromDesign = shown("unchecked", "from a design");
const notChecked = shown("unchecked", "not checked");

const states: Record<string, ShownState> = {
  // A record's own status, or the one its linked code gives it.
  proposed: shown("proposed", "proposed"),
  "in-progress": shown("planned", "in progress"),
  planned: shown("planned", "planned"),
  built: shown("built", "built", "good"),
  implemented: shown("built", "implemented", "good"),
  accepted: shown("accepted", "accepted", "good"),
  reviewed: shown("accepted", "reviewed", "good"),
  superseded: shown("dropped", "superseded"),
  unverified: shown("unchecked", "not checked", "look"),
  // A section of an imported document: its text is kept, nothing is claimed.
  "retained-unverified": notChecked,
  // How a design's records come in: nothing is said of how they stand.
  unspecified: fromDesign,
  "imported-contract": fromDesign,
  "imported-unverified": fromDesign,
  // A record in a version.
  dropped: shown("dropped", "dropped"),
  carried: shown("dropped", "carried to next"),
  disabled: shown("proposed", "optional, left out"),
  // A question, by its answer.
  open: shown("planned", "open"),
  answered: shown("accepted", "answered", "good"),
  // A link from a record to code.
  ok: shown("built", "unchanged", "good"),
  changed: shown("drifted", "code changed", "look"),
  moved: shown("drifted", "moved", "look"),
  missing: shown("drifted", "not found", "look"),
  ambiguous: shown("unchecked", "found in several places", "look"),
  unverifiable: shown("unchecked", "cannot be checked", "look"),
};

/** A state as Studio shows it. One this Studio does not know is shown by its
 * own name as not checked, never as something it may not be. */
export function shownState(state: string): ShownState {
  const name = state.replaceAll(/[_ ]/g, "-");
  return (
    (Object.hasOwn(states, name) && states[name]) ||
    shown("unchecked", name.replaceAll("-", " "))
  );
}

/** It says where the record is from, and nothing of how it stands. */
export const saysOnlyWhence = (state: string) =>
  shownState(state) === fromDesign;

const isSaidAs = (state: string) => {
  const { word } = shownState(state);
  return (other: string) => shownState(other).word === word;
};
/** How a design's record stands. A state that it gives itself is its own word:
 * nobody has said or checked it here. */
export function shownDesignState(state: string): ShownState {
  const own = shownState(state);
  return own === fromDesign || own === notChecked
    ? own
    : shown("unchecked", `${own.word}, it says`);
}
/** How any record stands: one of the plan, or one of a design. */
export const shownRecordState = (
  id: string,
  facts: StandFacts,
  isYours?: (question: string) => boolean,
) =>
  id.startsWith("plan:")
    ? howItStands(facts, isYours)
    : shownDesignState(facts.state);

/** What is known of a record when it is asked how it stands. */
export type StandFacts = Pick<SlateKind, "state"> & {
  [Fact in Exclude<keyof SlateKind, "state">]?: SlateKind[Fact] | undefined;
};
const nobodys = () => false;
/** How a record of the plan stands, wherever that is shown. The first that is so
 * says it: it goes no further before an answer of whoever looks; it is done,
 * but its code and the plan have come apart; its own state. */
export function howItStands(
  { state, kind, drift, waitsForAnswers }: StandFacts,
  /** Whether a question is one that whoever looks is to answer. */
  isYours: (question: string) => boolean = nobodys,
): ShownState {
  if (waitsForAnswers?.some(isYours)) return waitsForYou;
  const own = shownItemState(state, kind);
  return drift ? drifted(own) : own;
}

/** Every state that is said with the word of this one: those known here, and
 * those `there`, however they are written. */
export const alikeStates = (state: string, there: readonly string[]) =>
  [...new Set([state, ...Object.keys(states), ...there])]
    .filter(isSaidAs(state))
    .sort();

/** One state for each word, in the order of the words. */
export const oneForEachWord = (names: readonly string[]): string[] =>
  [...new Map(names.map((name) => [shownState(name).word, name]))]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, name]) => name);

/** The one of `names` that stands for the word of this state. */
export const sameWord = (state: string, names: readonly string[]) =>
  names.find(isSaidAs(state));

/** Done, but its code and the plan have come apart since. */
const drifted = (state: ShownState): ShownState =>
  state.tone === "good" ? shown("drifted", "drifted", "look") : state;

/** It cannot be built before an answer of whoever looks. */
export const waitsForYou: ShownState = shown("waits", "waits for you", "look");

/** A record's state in a version: a question is open until it is answered. */
export const shownItemState = (state: string, kind?: string): ShownState =>
  shownState(
    kind !== "question"
      ? state
      : state === "planned"
        ? "open"
        : state === "built" || state === "accepted"
          ? "answered"
          : state,
  );
