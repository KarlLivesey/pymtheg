// SPDX-License-Identifier: MIT
// Every state the server knows, as Studio shows it: one of eight marks, a
// plain word and a tone. The words are said here and nowhere else.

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
  "retained-unverified": shown("unchecked", "not checked"),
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

/** The states that are said with the same word, this one first. */
export function alikeStates(state: string): string[] {
  const { word } = shownState(state);
  const alike = Object.keys(states).filter((one) => states[one]!.word === word);
  return [state, ...alike.filter((one) => one !== state)];
}

/** One state for each word, in the order of the words. */
export const oneForEachWord = (names: readonly string[]): string[] =>
  names
    .filter(
      (name, i) =>
        !names.slice(0, i).some((one) => alikeStates(one).includes(name)),
    )
    .sort((a, b) => shownState(a).word.localeCompare(shownState(b).word));

/** Done, but its code and the plan have come apart since. */
export const drifted = (state: ShownState): ShownState =>
  state.tone === "good" ? { ...state, mark: "drifted", tone: "look" } : state;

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
