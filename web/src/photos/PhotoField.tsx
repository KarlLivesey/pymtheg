// SPDX-License-Identifier: MIT
// Photos beside a field for words, wherever one writes: pasted, dropped, or
// chosen with one quiet button. Each is seen small, and can be taken out.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { mostPhotos } from "../../../src/shared/photo-limits";
import type { Photos } from "./chosen-photos";
import { weightOf } from "./draw-anew";
import "./photos.css";

const picturesIn = (data: DataTransfer | null) =>
  [...(data?.files ?? [])].filter(({ type }) => type.startsWith("image/"));
const sign = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <circle cx="5.5" cy="6.25" r="1.25" />
    <path d="m2.5 12 3.75-3.5 2.25 2 2.75-3 2.75 3" />
  </svg>
);

export function PhotoField({
  photos: { photos, add, remove, trouble, reason, kept },
  isSaving,
  beside,
  children,
}: {
  photos: Photos;
  isSaving: boolean;
  /** The field for the words: what is pasted there, or dropped on it. */
  children: ReactNode;
  /** What else goes along, in the line with the button. */
  beside?: ReactNode;
}) {
  const file = useRef<HTMLInputElement>(null),
    [isOver, setOver] = useState(false);
  const isFull = photos.length >= mostPhotos;
  const chosen = useRef<HTMLUListElement>(null),
    opener = useRef<HTMLButtonElement>(null),
    /** Where the one was that was taken out: the next has the focus. */
    tookOut = useRef<number | null>(null);
  useEffect(() => {
    if (tookOut.current === null) return;
    const left = chosen.current?.querySelectorAll("button");
    (left?.[tookOut.current] ?? opener.current)?.focus();
    tookOut.current = null;
  }, [photos]);
  return (
    <div
      className="with-photos"
      data-over={isOver || undefined}
      onPaste={(event) => {
        const pictures = picturesIn(event.clipboardData);
        // Words copied from a document bring a picture of themselves along.
        if (
          !pictures.length ||
          isSaving ||
          event.clipboardData.types.includes("text/plain")
        )
          return;
        event.preventDefault();
        void add(pictures);
      }}
      onDragOver={(event) => {
        if (isSaving || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        if (isSaving || !event.dataTransfer.files.length) return;
        event.preventDefault();
        void add([...event.dataTransfer.files]);
      }}
    >
      {children}
      {photos.length > 0 && (
        <ul
          ref={chosen}
          className="photos-chosen"
          aria-label="Photos that go along"
        >
          {photos.map((photo, i) => (
            <li key={photo.url}>
              <img
                src={photo.url}
                style={{ aspectRatio: `${photo.width} / ${photo.height}` }}
                alt={`Photo ${i + 1}, ${weightOf(photo.bytes)}`}
              />
              <IconButton
                label={`Take photo ${i + 1} out`}
                disabled={isSaving}
                onClick={() => {
                  tookOut.current = i;
                  remove(photo);
                }}
              >
                <span aria-hidden="true">×</span>
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className="photos-add">
        <Button
          ref={opener}
          look="quiet"
          bar
          reason={
            isSaving
              ? "Sending…"
              : (reason ??
                (isFull
                  ? `${mostPhotos} photos go with one message`
                  : undefined))
          }
          title="Or paste one, or drop it here"
          onClick={() => file.current?.click()}
        >
          {sign} {photos.length ? "Another photo" : "Add a photo"}
        </Button>
        {beside}
        <input
          ref={file}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={({ target }) => {
            void add([...(target.files ?? [])]);
            // The same one can be chosen again.
            target.value = "";
          }}
        />
      </div>
      {photos.length > 0 && kept !== "all" && (
        <p className="photos-trouble">
          A reload would lose{" "}
          {kept === "words" ? "these photos" : "this, words and photos"}: the
          browser has no more room for {kept === "words" ? "them" : "it"}.
          {kept === "words" && " Your words are kept."}
        </p>
      )}
      {trouble && (
        <p role="alert" className="photos-trouble">
          {trouble}
        </p>
      )}
    </div>
  );
}

/** Who gets what is sent, for beside the button that sends it. */
export function whoReads(
  photos: number,
  {
    isYetTo,
    withChoice,
  }: {
    isYetTo?: boolean;
    /** There are choices, and this goes along with one. */
    withChoice?: boolean;
  } = {},
) {
  const all = `All who have the project ${isYetTo ? "will read" : "read"} it.`,
    [they, go, stay] =
      photos === 1 ? ["photo", "goes", "stays"] : ["photos", "go", "stay"];
  if (!photos)
    return withChoice ? `${all} Your words go along with a choice.` : all;
  return `${all} The ${they} ${withChoice ? `${go} along with a choice, and ${stay}` : stay} on this machine.`;
}
