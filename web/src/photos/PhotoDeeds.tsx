// SPDX-License-Identifier: MIT
// What a person does with a photo that lies here: take it into the design, or
// remove it. Neither can be taken back, so a line at the photo says first what
// comes of it.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { PhotoNow } from "../../../src/architecture/photo-files";
import { mostInDesign } from "../../../src/shared/photo-limits";
import type {
  PhotoGoesResult,
  PhotoRemovedResult,
} from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { counted } from "../app-helpers";
import { Button } from "../ui/Button";
import { weightOf } from "./draw-anew";

export interface OfPhotos {
  /** Who does it, where Git does not say. */
  by: { by?: string };
  /** What the design has of photos now. */
  inDesign: { count: number; bytes: number } | undefined;
  /** It is to be read again. */
  onChanged: () => void;
}
/** Null while nobody has said who one is: then there is only to look. */
export const PhotoDeedsOf = createContext<OfPhotos | null>(null);

export type Asks = "design" | "remove" | null;

export function PhotoDeeds({
  question,
  photo,
  asks,
  onAsk,
  onRemoved,
}: {
  question: string;
  photo: PhotoNow;
  /** What it says now that it would do. */
  asks: Asks;
  onAsk: (asks: Asks) => void;
  /** It is gone: what there is to know of that. */
  onRemoved: (told: string) => void;
}) {
  const of = useContext(PhotoDeedsOf);
  const [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const line = useRef<HTMLDivElement>(null),
    stands = `${asks} ${photo.where}`,
    last = useRef(stands);
  // What was pressed is gone with the press: the focus is on what is there.
  useEffect(() => {
    if (last.current !== stands)
      line.current?.querySelector<HTMLElement>("button")?.focus();
    last.current = stands;
  }, [stands]);
  if (!of) return null;
  const isInDesign = photo.where === "design",
    { inDesign = { count: 0, bytes: 0 }, onChanged } = of;
  async function change<T>(
    route: string,
    done: (result: Extract<T, { saved: unknown }>) => void,
  ) {
    setSaving(true);
    setTrouble("");
    try {
      const result = (await api(`questions/photo/${route}`, {
        question,
        photo: photo.file,
        ...of?.by,
      })) as T & ({ saved: unknown } | { refused: string; message: string });
      if ("refused" in result) setTrouble(result.message);
      else done(result as Extract<T, { saved: unknown }>);
    } catch (error) {
      setTrouble(
        `Not done: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
    }
  }
  const take = () =>
    void change<PhotoGoesResult>("with-design", () => {
      onAsk(null);
      onChanged();
    });
  const remove = () =>
    void change<PhotoRemovedResult>("remove", ({ saved }) => {
      onRemoved(
        [
          "The photo is removed.",
          ...(saved.wasInDesign
            ? ["If it was committed, Git still has it in its history."]
            : []),
          ...(saved.left ?? []).map(
            ({ worktree, why }) => `Not in worktree ${worktree}: ${why}.`,
          ),
        ].join(" "),
      );
      onChanged();
    });
  const saving = isSaving ? "Saving…" : undefined;
  const ask = (next: Asks) => {
    setTrouble("");
    onAsk(next);
  };
  return (
    <div ref={line} className="photo-deeds" aria-busy={isSaving}>
      {asks === null ? (
        <>
          {!isInDesign && (
            <Button
              look="quiet"
              bar
              reason={
                photo.bytes > mostInDesign
                  ? `It weighs ${weightOf(photo.bytes)}; at most ${weightOf(mostInDesign)} goes with the design`
                  : undefined
              }
              onClick={() => ask("design")}
            >
              Take it into the design
            </Button>
          )}
          <Button look="quiet" bar onClick={() => ask("remove")}>
            Remove
          </Button>
        </>
      ) : (
        <>
          <p role="status">
            {asks === "design"
              ? `Everybody with the repository gets it, and Git keeps it for good, also after it is removed. It weighs ${weightOf(photo.bytes)}; the design has ${counted(inDesign.count + 1, "photo", "photos")} with it, ${weightOf(inDesign.bytes + photo.bytes)}.`
              : isInDesign
                ? "It goes from the design and from this machine. If it was committed, Git still has it in its history. What was said stays."
                : "It goes from this machine, for good. What was said stays."}
          </p>
          <Button reason={saving} onClick={() => ask(null)}>
            {asks === "design" ? "Not now" : "Keep it"}
          </Button>
          <Button
            look="primary"
            reason={saving}
            onClick={asks === "design" ? take : remove}
          >
            {asks === "design" ? "Take it into the design" : "Remove it"}
          </Button>
        </>
      )}
      {trouble && <p role="alert">{trouble}</p>}
    </div>
  );
}
