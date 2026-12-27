// SPDX-License-Identifier: MIT
// What was written to a question and not sent yet, with what it was begun as.
// It stays in this tab until it is: over another view, a failed save and a
// reload.
import { useSyncExternalStore } from "react";
import { keepInTab, readFromTab } from "../tab-store";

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

/** What is written and not sent, by what it belongs to. */
function draftsIn<T extends { words: string }>(name: string) {
  const drafts = (readFromTab(name) ?? {}) as Record<string, T>;
  const readers = new Set<() => void>();
  function follow(reader: () => void) {
    readers.add(reader);
    return () => void readers.delete(reader);
  }
  const keep = (of: string, draft: T) => {
    if (draft.words) drafts[of] = draft;
    else delete drafts[of];
    keepInTab(name, drafts);
    for (const reader of readers) reader();
  };
  return {
    /** The one that `isOf` finds, where it finds just one; else `of`. */
    useKey: (of: string, isOf: (key: string) => boolean) =>
      useSyncExternalStore(follow, () => {
        if (drafts[of]) return of;
        const found = Object.keys(drafts).filter(isOf);
        return found.length === 1 ? found[0]! : of;
      }),
    useDraft: (of: string) => useSyncExternalStore(follow, () => drafts[of]),
    keep,
    /** Clears what was sent, and nothing that was written since. */
    drop: (of: string, sent: T | undefined) => {
      if (sent && drafts[of] === sent) keep(of, { ...sent, words: "" });
    },
    /** Gives words back that were sent, unless others were written since. */
    restore: (of: string, draft: T) => {
      if (!drafts[of]) keep(of, draft);
    },
  };
}

export const {
  useDraft: useAnswerDraft,
  keep: keepAnswerDraft,
  drop: dropAnswerDraft,
  restore: restoreAnswerDraft,
} = draftsIn<Draft>("answers");

/** A question why, by what it is about, and whom it is for. */
export const {
  useKey: useWhyKey,
  useDraft: useWhyDraft,
  keep: keepWhyDraft,
  drop: dropWhyDraft,
} = draftsIn<{ words: string; target: string }>("why");
