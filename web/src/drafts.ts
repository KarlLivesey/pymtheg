// SPDX-License-Identifier: MIT
// What was written and is not kept yet, by what it belongs to. It stays in
// this tab until it is: over another view, a failed save and a reload. Photos
// are part of what was written; in the tab they lie apart from the words, which
// come first where there is little room.
import { useSyncExternalStore } from "react";
import type { ChosenPhoto } from "./photos/draw-anew";
import {
  hasPhotosInTab,
  keepInTab,
  keepWordsInTab,
  keepPhotosInTab,
  readFromTab,
  readPhotosFromTab,
} from "./tab-store";

export interface Written {
  words: string;
  /** What goes along with them. */
  photos?: readonly ChosenPhoto[];
}
export const noPhotos: readonly ChosenPhoto[] = [];

export function draftsIn<T extends Written>(
  name: string,
  {
    isGone = ({ words, photos }) => !words && !photos?.length,
    asLeft = (draft) => draft,
  }: {
    /** Nothing is written: it need not be kept. */
    isGone?: (draft: T) => boolean;
    /** What a draft of before the page was loaded is now; none is let go. */
    asLeft?: (draft: T) => T | undefined;
  } = {},
) {
  const drafts: Record<string, T> = {},
    photosOf = (of: string) => `${name} ${of}`;
  for (const [of, draft] of Object.entries(
    (readFromTab(name) ?? {}) as Record<string, T>,
  )) {
    const photos = readPhotosFromTab(photosOf(of)) as T["photos"] | null,
      left = asLeft(photos ? { ...draft, photos } : draft);
    if (left && !isGone(left)) drafts[of] = left;
  }
  let hasWordsKept = true;
  const readers = new Set<() => void>();
  function follow(reader: () => void) {
    readers.add(reader);
    return () => void readers.delete(reader);
  }
  const put = (of: string, draft: T | undefined) => {
    const before = drafts[of]?.photos;
    if (draft) drafts[of] = draft;
    else delete drafts[of];
    // The words first.
    hasWordsKept = keepWordsInTab(
      name,
      // Without their photos: what is undefined is not written.
      Object.fromEntries(
        Object.entries(drafts).map(([one, words]) => [
          one,
          { ...words, photos: undefined },
        ]),
      ),
    );
    if (draft?.photos !== before) keepPhotosInTab(photosOf(of), draft?.photos);
    for (const reader of readers) reader();
  };
  const keep = (of: string, draft: T) =>
    put(of, isGone(draft) ? undefined : draft);
  return {
    useDraft: (of: string) => useSyncExternalStore(follow, () => drafts[of]),
    now: (of: string): T | undefined => drafts[of],
    all: (): readonly T[] => Object.values(drafts),
    names: (): readonly string[] => Object.keys(drafts),
    /** What it belongs to has another name; what is there already stays. */
    move: (of: string, to: string) => {
      const draft = drafts[of];
      if (!draft || drafts[to]) return;
      put(to, draft);
      put(of, undefined);
    },
    keep,
    /** Clears what was sent, and nothing that was written since. */
    drop: (of: string, sent: T | undefined) => {
      if (sent && drafts[of] === sent) put(of, undefined);
    },
    /** Puts back what did not arrive, before what was written since: neither
     * is lost. */
    giveBack: (of: string, sent: T) => {
      const now = drafts[of];
      if (!now) return keep(of, sent);
      if (now === sent) return;
      const { words, photos = noPhotos } = now;
      put(of, {
        ...sent,
        words: words.includes(sent.words)
          ? words
          : [sent.words, words].filter(Boolean).join("\n\n"),
        photos: [
          ...(sent.photos ?? noPhotos).filter(
            (one) => !photos.some(({ url }) => url === one.url),
          ),
          ...photos,
        ],
      });
    },
    /** What of it a reload would have. */
    kept: (of: string): "all" | "words" | "nothing" =>
      !hasWordsKept
        ? "nothing"
        : !drafts[of]?.photos?.length || hasPhotosInTab(photosOf(of))
          ? "all"
          : "words",
    /** Takes over, once, the draft that releases up to 0.9.26 kept under a name
     * of its own. */
    takeOver: (before: string, of: string, as: (draft: object) => T) => {
      const draft = readFromTab(before);
      if (draft && !drafts[of]) keep(of, as(draft));
      keepInTab(before, null);
    },
    /** Gives back what was sent, unless something was written since. */
    restore: (of: string, draft: T) => {
      if (!drafts[of]) keep(of, draft);
    },
  };
}
export type Drafts<T extends Written> = ReturnType<typeof draftsIn<T>>;
