// SPDX-License-Identifier: MIT
// The photos chosen for a field and not sent yet. They stay in this tab as the
// words do, but apart from them: where there is no room for a photo the words
// are kept all the same.
import { useState, useSyncExternalStore } from "react";
import { keepInTab, readFromTab } from "../tab-store";
import { drawnAnew, type ChosenPhoto } from "./draw-anew";

export const mostPhotos = 4;
/** Why nothing can be sent for a moment. */
export const readingIt = "Reading the picture…";
const none: readonly ChosenPhoto[] = [];
const chosen = new Map<string, readonly ChosenPhoto[]>();
const readers = new Set<() => void>();
const nameOf = (field: string) => `photos ${field}`;

export function photosIn(field: string): readonly ChosenPhoto[] {
  if (!chosen.has(field))
    chosen.set(
      field,
      (readFromTab(nameOf(field)) as ChosenPhoto[] | null) ?? none,
    );
  return chosen.get(field)!;
}
/** False where the tab has no room for them: a reload would lose them. */
export function keepPhotos(field: string, photos: readonly ChosenPhoto[]) {
  chosen.set(field, photos);
  const isKept = keepInTab(nameOf(field), photos.length ? photos : null);
  if (!isKept) keepInTab(nameOf(field), null);
  for (const reader of readers) reader();
  return isKept;
}
/** They go along where their words go. */
export function movePhotos(from: string, to: string) {
  const photos = photosIn(from);
  if (!photos.length) return;
  keepPhotos(from, []);
  keepPhotos(to, photos);
}
const follow = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

/** The photos of one field, and what can be done with them. */
export function usePhotos(field: string) {
  const photos = useSyncExternalStore(follow, () => photosIn(field));
  const [trouble, setTrouble] = useState(""),
    [isReading, setReading] = useState(false),
    [isKept, setKept] = useState(true);
  async function add(files: readonly File[]) {
    setTrouble("");
    setReading(true);
    const troubles: string[] = [];
    for (const file of files) {
      try {
        // Others can have come while it was drawn: it is counted after that.
        const photo =
            photosIn(field).length < mostPhotos ? await drawnAnew(file) : null,
          now = photosIn(field);
        if (!photo || now.length >= mostPhotos) {
          troubles.push(`${mostPhotos} photos go with one message.`);
          break;
        }
        // The same picture twice is one.
        if (!now.some(({ url }) => url === photo.url))
          setKept(keepPhotos(field, [...now, photo]));
      } catch (error) {
        troubles.push(error instanceof Error ? error.message : String(error));
      }
    }
    setTrouble(troubles.join(" "));
    setReading(false);
  }
  return {
    photos,
    trouble,
    isReading,
    /** Whether a reload keeps them. */
    isKept: isKept || !photos.length,
    add,
    remove: (photo: ChosenPhoto) => {
      setTrouble("");
      setKept(
        keepPhotos(
          field,
          photosIn(field).filter((one) => one !== photo),
        ),
      );
    },
  };
}
export type Photos = ReturnType<typeof usePhotos>;

/** As a request takes them. */
export const sentPhotos = (photos: readonly ChosenPhoto[]) =>
  photos.length
    ? { photos: photos.map(({ url }) => ({ data: url.split(",")[1] })) }
    : {};
