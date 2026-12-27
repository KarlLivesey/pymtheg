// SPDX-License-Identifier: MIT
// What was written to a question and not sent yet. It stays in this tab until
// it is: over another view, a failed save and a reload.
import { useSyncExternalStore } from "react";

const storeKey = "pymtheg-answers";

function read(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(storeKey) ?? "{}") as Record<
      string,
      string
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

const answerDraft = (question: string) => drafts[question] ?? "";
export const useAnswerDraft = (question: string) =>
  useSyncExternalStore(follow, () => answerDraft(question));

export function keepAnswerDraft(question: string, words: string) {
  if (words) drafts[question] = words;
  else delete drafts[question];
  try {
    sessionStorage.setItem(storeKey, JSON.stringify(drafts));
  } catch {
    // Storage refused: it is kept until a reload.
  }
  for (const reader of readers) reader();
}
/** Clears what was sent, and nothing that was written since. */
export function dropAnswerDraft(question: string, sent: string) {
  if (answerDraft(question) === sent) keepAnswerDraft(question, "");
}
/** Gives words back that were sent, unless others were written since. */
export function restoreAnswerDraft(question: string, words: string) {
  if (!answerDraft(question)) keepAnswerDraft(question, words);
}
/** What is to be added to a question has a draft of its own. */
export const remarkOn = (question: string) => `${question} remark`;
