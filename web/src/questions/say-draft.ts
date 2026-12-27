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
/** Clears what was sent, and nothing that was written since. */
export function dropSayDraft(sent: SayDraft) {
  if (draft?.words === sent.words) keepSayDraft(null);
}
