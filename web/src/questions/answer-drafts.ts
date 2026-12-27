// SPDX-License-Identifier: MIT
// What was written to a question and not sent yet. It stays in this tab until
// it is: over another view, a failed save and a reload.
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

export const answerDraft = (question: string) => drafts[question] ?? "";
export function keepAnswerDraft(question: string, words: string) {
  if (words) drafts[question] = words;
  else delete drafts[question];
  try {
    sessionStorage.setItem(storeKey, JSON.stringify(drafts));
  } catch {
    // Storage refused: it is kept until a reload.
  }
}
