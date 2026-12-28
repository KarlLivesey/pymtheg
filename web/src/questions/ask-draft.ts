// SPDX-License-Identifier: MIT
// A question that is written and not asked yet. It is begun with the first
// change of anything in it, and stays in this tab until it is asked: over a
// closed dialog, a failed save and a reload.
import { draftsIn, type Written } from "../drafts";
import type { AskedAbout } from "./asked-about";

/** Its words are the question itself. */
export interface AskDraft extends Written {
  situation: string;
  /** A name, or one of a kind. */
  target: string;
  choices: { title: string; means: string }[];
  waits: boolean;
  /** The question's own: sent twice, it is asked once. Another text has
   * another. */
  key: string;
  /** Where one was when it was begun. */
  about: AskedAbout | null;
}
export const notBegun = (about: AskedAbout | null): AskDraft => ({
  words: "",
  situation: "",
  target: "agent",
  choices: [],
  waits: false,
  key: crypto.randomUUID(),
  about,
});

/** Whether it is a sentence and what helps to answer it, and nothing more. */
export const isOnlyWords = ({ choices, waits, target }: AskDraft) =>
  !choices.length && !waits && target === notBegun(null).target;
/** Whether something of it would be missed. */
export const isBegun = (one: AskDraft) =>
  !!one.words.trim() ||
  !!one.situation.trim() ||
  !!one.photos?.length ||
  !isOnlyWords(one);

/** The one there is, the same in every panel. It is kept also when only what
 * it is about was taken off. */
export const asked = "question";
export const askDrafts = draftsIn<AskDraft>("asked", {
  isGone: () => false,
  asLeft: (draft) => ({ ...draft, key: draft.key ?? crypto.randomUUID() }),
});
askDrafts.takeOver("ask", asked, (draft) => {
  const { title, ...rest } = draft as AskDraft & { title: string };
  return { ...notBegun(null), ...rest, words: title };
});
