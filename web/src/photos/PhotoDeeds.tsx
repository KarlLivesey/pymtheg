// SPDX-License-Identifier: MIT
// What a person does with a photo that lies here: take it into the design, or
// remove it. Neither can be taken back, so a line at the photo says first what
// comes of it.
import {
  createContext,
  useContext,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import type { PhotoNow } from "../../../src/architecture/photo-files";
import { mostInDesign } from "../../../src/shared/photo-limits";
import type {
  PhotoGoesResult,
  PhotoRemovedResult,
} from "../../../src/studio/questions-protocol";
import { api, ApiError, bytesOf } from "../api";
import { counted } from "../app-helpers";
import { Button } from "../ui/Button";
import { weightOf } from "./draw-anew";
import { OnSend } from "../questions/useQuestionSave";
import { photoPath } from "./photo-read";

export interface OfPhotos {
  /** Who does it, where Git does not say. */
  by: { by?: string };
  /** It is to be read again. */
  onChanged: () => void;
}
/** Null while nobody has said who one is: then there is only to look. */
export const PhotoDeedsOf = createContext<OfPhotos | null>(null);

export type Asks = "design" | "remove" | null;
type Reply<T> = { saved: T } | { refused: string; message: string };
type Goes = Extract<PhotoGoesResult, { saved: unknown }>["saved"];
type Removed = Extract<PhotoRemovedResult, { saved: unknown }>["saved"];

const inGit = "If it was committed, Git still has it in its history.";
/** The second press of a double click was meant for what stood there before. */
const once = (press: () => void) => (event: MouseEvent) => {
  if (event.detail < 2) press();
};

/** Of one photo in one place: another photo, or the same one elsewhere, has
 * another of these. */
export function PhotoDeeds({
  question,
  photo,
  isUnknown,
  asks,
  onAsk,
  onRemoved,
  onStands,
}: {
  question: string;
  photo: PhotoNow;
  /** An answer was lost, and Studio could not say what became of it. */
  isUnknown: boolean;
  /** What it says now that it would do. */
  asks: Asks;
  onAsk: (asks: Asks) => void;
  /** It is gone: what there is to know of that. */
  onRemoved: (told: string) => void;
  /** Where it is by now, before it is read again; undefined is not known. */
  onStands: (now: PhotoNow | undefined) => void;
}) {
  const of = useContext(PhotoDeedsOf),
    onSend = useContext(OnSend);
  const [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState(""),
    /** What the design would have, once the server has said it. */
    [goes, setGoes] = useState<Goes["inDesign"]>();
  /** A reply to a question that was closed since is none to this one. */
  const asked = useRef(0);
  if (!of) return null;
  const { by, onChanged } = of,
    isInDesign = photo.where === "design",
    lies = !isInDesign && photo.designOf;
  const send = async <T,>(route: string, more: object = {}) => {
    onSend?.();
    return (await api(`questions/photo/${route}`, {
      question,
      photo: photo.file,
      ...more,
      ...by,
    })) as Reply<T>;
  };
  const wentIn = ({ photo: now }: Goes) => {
    onStands(now);
    onAsk(null);
    onChanged();
  };
  async function ask(next: Asks) {
    const turn = ++asked.current;
    setTrouble("");
    setGoes(undefined);
    onAsk(next);
    if (next !== "design") return;
    try {
      const reply = await send<Goes>("with-design");
      if (turn !== asked.current) return;
      if ("refused" in reply) setTrouble(reply.message);
      else if (reply.saved.isDone) wentIn(reply.saved);
      else setGoes(reply.saved.inDesign);
    } catch (error) {
      if (turn === asked.current) setTrouble(wordsOf(error));
    }
  }
  /** Does it. Where no answer says what became of it, that is looked up. */
  async function change<T>(
    sending: Promise<Reply<T>>,
    done: (saved: T) => void,
    look: () => Promise<string | undefined>,
  ) {
    setSaving(true);
    setTrouble("");
    try {
      const reply = await sending;
      if ("refused" in reply) setTrouble(reply.message);
      else done(reply.saved);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500)
        setTrouble(`Not done: ${error.message}`);
      else
        try {
          const stands = await look();
          if (stands) setTrouble(`No answer came. ${stands}`);
        } catch {
          onStands(undefined);
        }
    } finally {
      setSaving(false);
    }
  }
  const take = () =>
    void change(
      send<Goes>("with-design", { isSure: true }),
      wentIn,
      async () => {
        const reply = await send<Goes>("with-design");
        if ("refused" in reply) return reply.message;
        if (!reply.saved.isDone) return "It is not in the design. Try again.";
        wentIn(reply.saved);
        return undefined;
      },
    );
  const removed = ({ wasInDesign, left = [] }: Partial<Removed>) => {
    onRemoved(
      [
        "The photo is removed.",
        ...(wasInDesign ? [inGit] : []),
        ...left.map(
          ({ worktree, why }) => `Not in worktree ${worktree}: ${why}.`,
        ),
      ].join(" "),
    );
    onChanged();
  };
  const remove = () =>
    void change(send<Removed>("remove"), removed, async () => {
      try {
        await bytesOf(photoPath(question, photo.file));
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        removed({ wasInDesign: isInDesign });
        return undefined;
      }
      onChanged();
      return "It can still be seen here. Try again.";
    });
  const saving = isSaving ? "Saving…" : undefined;
  if (isUnknown)
    return (
      <>
        <p role="alert" className="photo-trouble">
          It is not known whether that was done: Studio did not answer.
        </p>
        <div className="photo-deeds">
          <Button bar onClick={onChanged}>
            Look again
          </Button>
        </div>
      </>
    );
  return (
    <>
      {asks && (
        // Above what was pressed, which stays where it was.
        <div className="photo-asks" aria-busy={isSaving}>
          <p role="status">
            {asks === "design"
              ? `Everybody with the repository gets it, and Git keeps it for good, also after it is removed. It weighs ${weightOf(photo.bytes)}${goes ? `; the design has ${counted(goes.count, "photo", "photos")} with it, ${weightOf(goes.bytes)}` : ""}.`
              : lies
                ? `It is in the design of worktree ${lies}, and is removed there.`
                : isInDesign
                  ? `It goes from the design and from this machine. ${inGit} What was said stays.`
                  : "It goes from this machine, for good. What was said stays."}
          </p>
          {!(asks === "remove" && lies) && (
            <Button
              look="primary"
              reason={
                saving ??
                (asks === "remove" || goes
                  ? undefined
                  : trouble
                    ? "It cannot go now"
                    : "Looking at the design…")
              }
              onClick={once(asks === "design" ? take : remove)}
            >
              {asks === "design" ? "Take it into the design" : "Remove it"}
            </Button>
          )}
        </div>
      )}
      {trouble && (
        <p role="alert" className="photo-trouble">
          {trouble}
        </p>
      )}
      <div className="photo-deeds">
        {!isInDesign && (
          <Press
            label="Take it into the design"
            back="Not now"
            isBack={asks === "design"}
            isAway={asks === "remove"}
            reason={
              saving ??
              (photo.bytes > mostInDesign
                ? `It weighs ${weightOf(photo.bytes)}; at most ${weightOf(mostInDesign)} goes with the design`
                : undefined)
            }
            onPress={() => void ask(asks ? null : "design")}
          />
        )}
        <Press
          label="Remove"
          back="Keep it"
          isBack={asks === "remove"}
          isAway={asks === "design"}
          reason={saving}
          onPress={() => void ask(asks ? null : "remove")}
        />
      </div>
    </>
  );
}
const wordsOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Asks, and then takes that back from the same place: whoever presses twice
 * has done nothing. It is as wide with either word, so nothing moves. */
function Press({
  label,
  back,
  isBack,
  isAway,
  reason,
  onPress,
}: {
  label: string;
  back: string;
  isBack: boolean;
  /** The other one was pressed: its place stays empty. */
  isAway: boolean;
  reason: string | undefined;
  onPress: () => void;
}) {
  return (
    <Button
      look="quiet"
      bar
      reason={reason}
      data-away={isAway || undefined}
      onClick={once(onPress)}
    >
      <span className="photo-press">
        <span data-away={isBack || undefined}>{label}</span>
        <span data-away={!isBack || undefined}>{back}</span>
      </span>
    </Button>
  );
}
