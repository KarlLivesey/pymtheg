// SPDX-License-Identifier: MIT
// What was written to a question and not sent yet, with what it was begun as.
// It stays in this tab until it is: over another view, a failed save and a
// reload.
import { useSyncExternalStore } from "react";

/** What sending it would do: settle the question, suggest an answer, reply to
 * whoever asked back, or add something that decides nothing. */
export type BegunAs = "decision" | "suggestion" | "reply" | "remark";
export interface Draft {
  words: string;
  as: BegunAs;
  /** How many answers there were when it was begun. */
  seen: number;
  /** The notes that were only here whose words are in it: they go once it is
   * said. */
  notes?: Notes;
}
export interface Notes {
  /** Each with whose it is, to name them. */
  of: { id: string; whose: string }[];
  /** What stood in the field before them. */
  before: string;
}

const storeKey = "pymtheg-answers";

function read(): Record<string, Draft> {
  try {
    return JSON.parse(sessionStorage.getItem(storeKey) ?? "{}") as Record<
      string,
      Draft
    >;
  } catch {
    return {};
  }
}
const drafts = read();
const readers = new Set<() => void>();
function follow(reader: () => void) {
  readers.add(reader);
  return () => void readers.delete(reader);
}

export const useAnswerDraft = (question: string) =>
  useSyncExternalStore(follow, () => drafts[question]);

export function keepAnswerDraft(question: string, draft: Draft) {
  if (draft.words) drafts[question] = draft;
  else delete drafts[question];
  try {
    sessionStorage.setItem(storeKey, JSON.stringify(drafts));
  } catch {
    // Storage refused: it is kept until a reload.
  }
  for (const reader of readers) reader();
}
/** Clears what was sent, and nothing that was written since. */
export function dropAnswerDraft(question: string, sent: Draft | undefined) {
  if (sent && drafts[question] === sent)
    keepAnswerDraft(question, { ...sent, words: "" });
}
/** Gives words back that were sent, unless others were written since. */
export function restoreAnswerDraft(question: string, draft: Draft) {
  if (!drafts[question]) keepAnswerDraft(question, draft);
}
