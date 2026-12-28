// SPDX-License-Identifier: MIT
// The photos of something that was said, small under its words. A press shows
// one large, with the others a step beside it.
import { useEffect, useRef, useState } from "react";
import type { PhotoNow } from "../../../src/architecture/photo-files";
import { moment } from "../home/moment";
import { IconButton } from "../ui/IconButton";
import { useBackCloses } from "../ui/useBackCloses";
import { useModal } from "../ui/useModal";
import { PhotoDeeds, type Asks } from "./PhotoDeeds";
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
  /** The one that is large, by its file: whatever is added or removed, it is
   * no other. */
  const [open, setOpen] = useState<string | null>(null),
    /** What there is to know of one that was removed. */
    [told, setTold] = useState("");
  const list = useRef<HTMLUListElement>(null),
    /** The one that was large last: it has the focus again, once the page
     * behind can have it. */
    last = useRef<string | null>(null);
  const removed = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (open === null && last.current !== null) {
      // One that was removed is soon no button any more.
      if (told) removed.current?.focus();
      else
        list.current
          ?.querySelector<HTMLElement>(`[data-photo="${last.current}"]`)
          ?.focus();
    }
    last.current = open;
  }, [open, told]);
  if (!photos?.length) return null;
  const here = photos.filter(({ where }) => where !== "not-here"),
    at = here.findIndex(({ file }) => file === open);
  // Removed elsewhere while it was large: what was asked of it is over too.
  if (open !== null && at < 0) {
    setOpen(null);
    setTold("That photo is not here any more.");
  }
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
                {who} added it on another machine, or it was removed.
              </p>
            ) : (
              <Small
                question={of.question}
                photo={photo}
                label={`Photo${photos.length > 1 ? ` ${i + 1} of ${photos.length}` : ""}. ${inWords}. Show it large`}
                onOpen={() => {
                  setTold("");
                  setOpen(photo.file);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      <p ref={removed} role="status" tabIndex={-1} className="photos-told">
        {told}
      </p>
      {at >= 0 && (
        <Large
          question={of.question}
          photos={here}
          at={at}
          inWords={inWords}
          onGo={(to) => setOpen(here[to]!.file)}
          onClose={() => setOpen(null)}
          onRemoved={(words) => {
            setTold(words);
            setOpen(null);
          }}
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
      data-photo={photo.file}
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
  onRemoved,
}: {
  question: string;
  photos: readonly PhotoNow[];
  at: number;
  inWords: string;
  onGo: (at: number) => void;
  onClose: () => void;
  onRemoved: (told: string) => void;
}) {
  const read = photos[at]!,
    /** What was heard of it since it was read. */
    [heard, setHeard] = useState<{ of: PhotoNow; now: PhotoNow | undefined }>(),
    isUnknown = heard?.of === read && !heard.now,
    photo = (heard?.of === read && heard.now) || read,
    { url, error } = usePhoto(question, photo.file);
  const modal = useModal(true, onClose),
    [asked, setAsked] = useState<{ of: string; asks: Asks }>();
  // Asked of this photo where it is: what is so now ends what was asked before.
  const place = `${photo.file} ${isUnknown ? "" : photo.where} ${photo.designOf ?? ""}`,
    asks = asked?.of === place ? asked.asks : null,
    setAsks = (next: Asks) => setAsked({ of: place, asks: next });
  // Over is over, also where it comes back to the same place.
  if (asked && asked.of !== place) setAsked(undefined);
  useBackCloses(onClose);
  const go = (by: number) => {
    setAsks(null);
    onGo((at + by + photos.length) % photos.length);
  };
  // What had the focus can be gone with a step or a press: without it the keys
  // would do nothing.
  const { ref: dialog } = modal;
  useEffect(() => {
    const node = dialog.current;
    if (!node || node.contains(document.activeElement)) return;
    const next =
      node.querySelector<HTMLElement>(".photo-deeds button") ??
      node.querySelector<HTMLElement>("header button");
    next?.focus();
  }, [dialog, photo, place, asks]);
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
        // Held down, Enter presses once.
        if (event.key === "Enter" && event.repeat) event.preventDefault();
        // At the key: the dialog's own `cancel` cannot always be prevented.
        if (event.key === "Escape" && asks) {
          event.preventDefault();
          setAsks(null);
        }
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
        <small role="status">
          {photo.width} × {photo.height}, {weightOf(photo.bytes)}
          {!isUnknown && " · "}
          {isUnknown
            ? ""
            : photo.where === "design"
              ? "goes with the design"
              : photo.designOf === undefined
                ? "only on this machine"
                : `in the design of worktree ${photo.designOf}`}
        </small>
        {photos.length > 1 && (
          <IconButton label="The next one" onClick={() => go(1)}>
            <span aria-hidden="true">→</span>
          </IconButton>
        )}
        <PhotoDeeds
          key={place}
          question={question}
          photo={photo}
          isUnknown={isUnknown}
          asks={asks}
          onAsk={setAsks}
          onRemoved={onRemoved}
          onStands={(now) => setHeard({ of: read, now })}
        />
      </footer>
    </dialog>
  );
}
