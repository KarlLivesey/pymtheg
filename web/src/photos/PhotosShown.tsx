// SPDX-License-Identifier: MIT
// The photos of something that was said, small under its words. A press shows
// one large, with the others a step beside it.
import { useEffect, useRef, useState } from "react";
import type { PhotoNow } from "../../../src/architecture/photo-files";
import { moment } from "../home/moment";
import { IconButton } from "../ui/IconButton";
import { useBackCloses } from "../ui/useBackCloses";
import { useModal } from "../ui/useModal";
import { photoUrl, usePhoto } from "./photo-read";
import { weightOf } from "./draw-anew";
import "./photos.css";

export interface SaidWith {
  question: string;
  /** Who said it, when, and in what words. */
  by: string;
  at: string;
  words: string;
}

export function PhotosShown({
  photos,
  of,
}: {
  photos: readonly PhotoNow[] | undefined;
  of: SaidWith;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null),
    /** The one that was large last: it has the focus again, once the page
     * behind can have it. */
    last = useRef<number | null>(null);
  useEffect(() => {
    if (open === null && last.current !== null)
      list.current?.querySelectorAll("button")[last.current]?.focus();
    last.current = open;
  }, [open]);
  if (!photos?.length) return null;
  const here = photos.filter(({ where }) => where !== "not-here");
  const who = of.by === "you" ? "You" : of.by,
    inWords = `${who}, ${moment(of.at)}${of.words ? `: “${firstWords(of.words)}”` : ""}`;
  return (
    <>
      <ul
        ref={list}
        className="photos-shown"
        data-one={photos.length === 1 || undefined}
      >
        {photos.map((photo, i) => (
          <li key={photo.file}>
            {photo.where === "not-here" ? (
              <p className="photo-away">
                <strong>Not here</strong>
                {of.by} added it on another machine, or it was removed.
              </p>
            ) : (
              <Small
                question={of.question}
                photo={photo}
                label={`Photo${photos.length > 1 ? ` ${i + 1} of ${photos.length}` : ""}. ${inWords}. Show it large`}
                onOpen={() => setOpen(here.indexOf(photo))}
              />
            )}
          </li>
        ))}
      </ul>
      {open !== null && here[open] && (
        <Large
          question={of.question}
          photos={here}
          at={open}
          inWords={inWords}
          onGo={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
function firstWords(words: string) {
  const line = words.replace(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function Small({
  question,
  photo,
  label,
  onOpen,
}: {
  question: string;
  photo: PhotoNow;
  label: string;
  onOpen: () => void;
}) {
  const { url, error } = usePhoto(question, photo.file);
  return (
    <button
      type="button"
      className="photo-small"
      aria-label={error ? `${label}. ${error}` : label}
      // Its place is there before it is: nothing moves when it comes.
      style={{ aspectRatio: `${photo.width} / ${photo.height}` }}
      onClick={onOpen}
    >
      {url ? <img src={url} alt="" /> : <span>{error}</span>}
    </button>
  );
}

function Large({
  question,
  photos,
  at,
  inWords,
  onGo,
  onClose,
}: {
  question: string;
  photos: readonly PhotoNow[];
  at: number;
  inWords: string;
  onGo: (at: number) => void;
  onClose: () => void;
}) {
  const photo = photos[at]!,
    { url, error } = usePhoto(question, photo.file);
  const modal = useModal(true, onClose);
  useBackCloses(onClose);
  const go = (by: number) => onGo((at + by + photos.length) % photos.length);
  // The next is read already when one goes on to it.
  const next = photos[(at + 1) % photos.length]!.file;
  useEffect(
    () => void photoUrl(question, next).catch(() => {}),
    [question, next],
  );
  return (
    <dialog
      {...modal}
      className="photo-large"
      aria-label={`Photo. ${inWords}`}
      onKeyDown={(event) => {
        if (photos.length < 2) return;
        if (event.key === "ArrowRight") go(1);
        else if (event.key === "ArrowLeft") go(-1);
        else return;
        event.preventDefault();
      }}
    >
      <header>
        <p aria-live="polite">
          {photos.length > 1 && (
            <strong>
              {at + 1} of {photos.length}
            </strong>
          )}
          <span>{inWords}</span>
        </p>
        <IconButton label="Close" onClick={onClose} autoFocus>
          <span aria-hidden="true">×</span>
        </IconButton>
      </header>
      <div className="photo-stage">
        {url ? (
          <img
            src={url}
            width={photo.width}
            height={photo.height}
            alt={`Photo. ${inWords}`}
          />
        ) : (
          <p role="status">{error || "Reading the photo…"}</p>
        )}
      </div>
      <footer>
        {photos.length > 1 && (
          <IconButton label="The one before" onClick={() => go(-1)}>
            <span aria-hidden="true">←</span>
          </IconButton>
        )}
        <small>
          {photo.width} × {photo.height}, {weightOf(photo.bytes)} ·{" "}
          {photo.where === "design"
            ? "goes with the design"
            : "only on this machine"}
        </small>
        {photos.length > 1 && (
          <IconButton label="The next one" onClick={() => go(1)}>
            <span aria-hidden="true">→</span>
          </IconButton>
        )}
      </footer>
    </dialog>
  );
}
