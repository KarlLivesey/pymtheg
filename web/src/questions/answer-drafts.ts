// SPDX-License-Identifier: MIT
// What was written to a question and not sent yet, with what it was begun as.
// It stays in this tab until it is: over another view, a failed save and a
// reload.
import { draftsIn, type Written } from "../drafts";

/** What sending it would do: settle the question, suggest an answer, reply to
 * whoever asked back, or add something that decides nothing. */
export type BegunAs = "decision" | "suggestion" | "reply" | "remark";
export interface Draft extends Written {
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

export const answerDrafts = draftsIn<Draft>("answers");
export const {
  useDraft: useAnswerDraft,
  keep: keepAnswerDraft,
  drop: dropAnswerDraft,
  restore: restoreAnswerDraft,
} = answerDrafts;

/** What the notes' own field is kept under, apart from the answer's. */
export const notesOf = (question: string) => `only here ${question}`;

/** A question why, by what it is about, and whom it is for. */
export const {
  useDraft: useWhyDraft,
  keep: keepWhyDraft,
  drop: dropWhyDraft,
} = draftsIn<{
  words: string;
  target: string;
  /** As a question's draft has it (ask-draft.ts). */
  asKey?: string;
}>("why");

/** Photos whose words arrived without them, to be sent as a message. */
export const leftPhotos = (sent: Written | undefined, seen: number): Draft => ({
  as: "remark",
  seen,
  words: "",
  photos: sent?.photos ?? [],
});
