// SPDX-License-Identifier: MIT
// A question that is written and not asked yet. It is begun with the first
// change of anything in it, and stays in this tab until it is asked: over a
// closed dialog, a failed save and a reload.
import { useSyncExternalStore } from "react";
import type { AskedAbout } from "./asked-about";

const storeKey = "pymtheg-ask";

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

function read(): AskDraft | null {
  try {
    const kept = sessionStorage.getItem(storeKey);
    return kept
      ? { ...notBegun(null), ...(JSON.parse(kept) as Partial<AskDraft>) }
      : null;
  } catch {
    return null;
  }
}
let draft = read();
const readers = new Set<() => void>();
function follow(reader: () => void) {
  readers.add(reader);
  return () => void readers.delete(reader);
}
/** The one that is begun, the same in every dialog. */
export const useAskDraft = () => useSyncExternalStore(follow, () => draft);

export function keepAskDraft(next: AskDraft | null) {
  draft = next;
  try {
    if (next) sessionStorage.setItem(storeKey, JSON.stringify(next));
    else sessionStorage.removeItem(storeKey);
  } catch {
    // Storage refused: it is kept until a reload.
  }
  for (const reader of readers) reader();
}
/** Clears what was sent, and nothing that was written since. */
export function dropAskDraft(sent: AskDraft) {
  if (draft === sent) keepAskDraft(null);
}
