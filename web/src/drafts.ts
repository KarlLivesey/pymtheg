// SPDX-License-Identifier: MIT
// What was written and is not kept yet, by what it belongs to. It stays in
// this tab until it is: over another view, a failed save and a reload.
import { useSyncExternalStore } from "react";
import { keepInTab, readFromTab } from "./tab-store";

export function draftsIn<T extends { words: string }>(
  name: string,
  {
    isGone = ({ words }) => !words,
    asLeft = (draft) => draft,
  }: {
    /** Nothing is written: it need not be kept. */
    isGone?: (draft: T) => boolean;
    /** What a draft of before the page was loaded is now; none is let go. */
    asLeft?: (draft: T) => T | undefined;
  } = {},
) {
  const drafts: Record<string, T> = {};
  for (const [of, draft] of Object.entries(
    (readFromTab(name) ?? {}) as Record<string, T>,
  )) {
    const left = asLeft(draft);
    if (left) drafts[of] = left;
  }
  const readers = new Set<() => void>();
  function follow(reader: () => void) {
    readers.add(reader);
    return () => void readers.delete(reader);
  }
  const put = (of: string, draft: T | undefined) => {
    if (draft) drafts[of] = draft;
    else delete drafts[of];
    keepInTab(name, drafts);
    for (const reader of readers) reader();
  };
  const keep = (of: string, draft: T) =>
    put(of, isGone(draft) ? undefined : draft);
  return {
    useDraft: (of: string) => useSyncExternalStore(follow, () => drafts[of]),
    now: (of: string): T | undefined => drafts[of],
    keep,
    /** Clears what was sent, and nothing that was written since. */
    drop: (of: string, sent: T | undefined) => {
      if (sent && drafts[of] === sent) put(of, undefined);
    },
    /** Gives words back that were sent, unless others were written since. */
    restore: (of: string, draft: T) => {
      if (!drafts[of]) keep(of, draft);
    },
  };
}
