// SPDX-License-Identifier: MIT
// The photos chosen for a field and not sent yet. They are part of the draft
// that has the field's words (drafts.ts), and go where it goes.
import { useState } from "react";
import { mostPhotos } from "../../../src/shared/photo-limits";
import { noPhotos, type Drafts, type Written } from "../drafts";
import { drawnAnew, type ChosenPhoto } from "./draw-anew";

/** The photos of one draft, and what can be done with them. */
export function usePhotos<T extends Written>(
  drafts: Drafts<T>,
  of: string,
  /** What a photo begins, where nothing is written yet. */
  begun: () => T,
) {
  const photos = drafts.useDraft(of)?.photos ?? noPhotos;
  const [trouble, setTrouble] = useState(""),
    [isReading, setReading] = useState(false);
  const now = () => drafts.now(of)?.photos ?? noPhotos,
    keep = (next: readonly ChosenPhoto[]) =>
      drafts.keep(of, { ...(drafts.now(of) ?? begun()), photos: next });
  async function add(files: readonly File[]) {
    setTrouble("");
    setReading(true);
    const troubles: string[] = [];
    for (const file of files) {
      try {
        // Others can have come while it was drawn: it is counted after that.
        const photo = now().length < mostPhotos ? await drawnAnew(file) : null,
          chosen = now();
        if (!photo || chosen.length >= mostPhotos) {
          troubles.push(`${mostPhotos} photos go with one message.`);
          break;
        }
        // The same picture twice is one.
        if (!chosen.some(({ url }) => url === photo.url))
          keep([...chosen, photo]);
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
    /** What a reload would have, asked of the tab each time. */
    kept: drafts.kept(of),
    /** Why nothing can be sent for now. What did not arrive can have come back
     * to what was written since. */
    reason: isReading
      ? "Reading the picture…"
      : photos.length > mostPhotos
        ? `Take some out: ${mostPhotos} photos go with one message`
        : undefined,
    add,
    remove: (photo: ChosenPhoto) => {
      setTrouble("");
      keep(now().filter((one) => one !== photo));
    },
  };
}
export type Photos = ReturnType<typeof usePhotos>;

/** As a request takes them. */
export const sentPhotos = (photos: readonly ChosenPhoto[]) =>
  photos.length
    ? { photos: photos.map(({ url }) => ({ data: url.split(",")[1] })) }
    : {};
