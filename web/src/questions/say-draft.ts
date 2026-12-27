// SPDX-License-Identifier: MIT
// What is being said and is not sent yet. It stays in this tab until it is:
// over a closed panel, a failed save and a reload.
import { useSyncExternalStore } from "react";
import { keepInTab, readFromTab } from "../tab-store";
import type { AskedAbout } from "./asked-about";

export interface SayDraft {
  words: string;
  /** Where one was when it was begun. */
  about: AskedAbout | null;
}
let draft = readFromTab("say") as SayDraft | null;
const readers = new Set<() => void>();
function follow(reader: () => void) {
  readers.add(reader);
  return () => void readers.delete(reader);
}
export const useSayDraft = () => useSyncExternalStore(follow, () => draft);
export const sayDraft = () => draft;
export function keepSayDraft(next: SayDraft | null) {
  draft = next;
  keepInTab("say", next);
  for (const reader of readers) reader();
}
/** Puts back what did not arrive, or was taken back: before what was written
 * since, so that neither is lost. */
export function giveBackSayDraft(one: SayDraft) {
  if (draft?.words.includes(one.words)) return;
  keepSayDraft({
    ...one,
    words: [one.words, draft?.words].filter(Boolean).join("\n\n"),
  });
}
/** Clears what was sent, and nothing that was written since. */
export function dropSayDraft(sent: SayDraft) {
  if (draft?.words === sent.words) keepSayDraft(null);
}
