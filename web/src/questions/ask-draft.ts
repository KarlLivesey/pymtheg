// SPDX-License-Identifier: MIT
// A question that is written and not asked yet. It is begun with the first
// change of anything in it, and stays in this tab until it is asked: over a
// closed dialog, a failed save and a reload.
import { useSyncExternalStore } from "react";
import { keepWordsInTab, readFromTab } from "../tab-store";
import type { AskedAbout } from "./asked-about";

export interface AskDraft {
  title: string;
  situation: string;
  /** A name, or one of a kind. */
  target: string;
  choices: { title: string; means: string }[];
  waits: boolean;
  /** Where one was when it was begun. */
  about: AskedAbout | null;
}
export const notBegun = (about: AskedAbout | null): AskDraft => ({
  title: "",
  situation: "",
  target: "agent",
  choices: [],
  waits: false,
  about,
});

/** Whether it is a sentence and what helps to answer it, and nothing more. */
export const isOnlyWords = ({ choices, waits, target }: AskDraft) =>
  !choices.length && !waits && target === notBegun(null).target;
/** Whether something of it would be missed. */
export const isBegun = (one: AskDraft) =>
  !!one.title.trim() || !!one.situation.trim() || !isOnlyWords(one);

const kept = readFromTab("ask") as Partial<AskDraft> | null;
let draft: AskDraft | null = kept && { ...notBegun(null), ...kept };
const readers = new Set<() => void>();
function follow(reader: () => void) {
  readers.add(reader);
  return () => void readers.delete(reader);
}
/** The one that is begun, the same in every dialog. */
export const useAskDraft = () => useSyncExternalStore(follow, () => draft);

export const askDraft = () => draft;
export function keepAskDraft(next: AskDraft | null) {
  draft = next;
  keepWordsInTab("ask", next);
  for (const reader of readers) reader();
}
/** Clears what was sent, and nothing that was written since. */
export function dropAskDraft(sent: AskDraft) {
  if (draft === sent) keepAskDraft(null);
}
