// SPDX-License-Identifier: MIT
// Says something of the project from wherever one is, as feedback or as a
// question. It covers nothing one talks about, and one stays where one was.
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  SayResult,
  TakeBackFeedbackResult,
  TalkPage,
  WhyPage,
} from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { withMod } from "../ui/keys";
import { Segmented } from "../ui/Segmented";
import { AskForm, type AskedNow } from "./AskForm";
import {
  askDraft,
  isBegun,
  isOnlyWords,
  keepAskDraft,
  notBegun,
} from "./ask-draft";
import { aboutOf, aboutWords, type AskedAbout } from "./asked-about";
import {
  dropSayDraft,
  giveBackSayDraft,
  keepSayDraft,
  sayDraft,
  useSayDraft,
  type SayDraft,
} from "./say-draft";
import { useStaysInSight } from "./in-sight";
import {
  keepPhotos,
  movePhotos,
  photosIn,
  readingIt,
  sentPhotos,
  usePhotos,
} from "../photos/chosen-photos";
import { PhotoField, whoReads } from "../photos/PhotoField";
import { WhoAreYou } from "./WhoAreYou";
import { useYourName } from "./your-name";
import "./questions.css";
import "./say.css";

export type Saying = "feedback" | "question";

/** Takes back what was just said, before anybody has written under it. */
async function takeBackSaid(question: string, by: string | undefined) {
  const result = (await api("questions/take-back", {
    question,
    ...(by ? { by } : {}),
  })) as TakeBackFeedbackResult;
  if ("refused" in result) throw new Error(result.message);
}

/** The words and photos go along when one says them as the other after all. Where that has
 * something of its own, or would lose what it has no place for, each stays. */
function turnInto(next: Saying, about: AskedAbout | null) {
  const said = sayDraft(),
    asked = askDraft(),
    hasSaid = !!said?.words.trim() || photosIn("say").length > 0,
    hasAsked = (!!asked && isBegun(asked)) || photosIn("ask").length > 0;
  if (next === "question") {
    if (!hasSaid || hasAsked) return;
    const [title = "", ...rest] = (said?.words ?? "").trim().split("\n");
    if (said)
      keepAskDraft({
        ...notBegun(said.about),
        title: title.slice(0, 240),
        situation: [title.slice(240), ...rest].join("\n").trim(),
      });
    keepSayDraft(null);
    movePhotos("say", "ask");
  } else {
    if (hasSaid || !hasAsked || (asked && !isOnlyWords(asked))) return;
    if (asked)
      keepSayDraft({
        ...notSaid(about),
        about: asked.about,
        words: [asked.title, asked.situation].filter(Boolean).join("\n"),
      });
    keepAskDraft(null);
    movePhotos("ask", "say");
  }
}
/** An empty line has no words to find it by: then it is the file. */
const notSaid = (about: AskedAbout | null): SayDraft => ({
  words: "",
  about:
    about?.of === "file" && !about.text
      ? { of: "file", path: about.path }
      : about,
});

export function SayPanel({
  as,
  about: shown,
  symbol,
  call,
  from,
  list,
  isUnknown,
  onTurn,
  onClose,
  onSaid,
  onFailed,
}: {
  as: Saying;
  /** What is on the screen. */
  about: AskedAbout | null;
  /** The declaration chosen there, by its ID; else "". */
  symbol: string;
  /** Another number each time it is called. */
  call: number;
  /** What had the focus then. */
  from: HTMLElement | null;
  /** The talk as last read: who is known here, and who one is. */
  list: TalkPage | null;
  /** Nobody has said yet who one is: it is asked first. */
  isUnknown: boolean;
  onTurn: (as: Saying) => void;
  onClose: () => void;
  onSaid: (asked: AskedNow, as: Saying) => void;
  /** It was closed, and what was sent from it did not arrive. */
  onFailed: (why: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  // Where the declaration stands is told only if that is certain.
  const place = useRead<WhyPage>(
    symbol ? `questions/why?about=${encodeURIComponent(symbol)}` : null,
    0,
  );
  const about = (place.value && aboutOf(place.value)) || shown;
  // Called again, it has the focus again.
  useEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>("form :is(textarea, input)")
      ?.focus();
  }, [call, as, isUnknown]);
  // While something is sent its field is locked, and the page has the focus.
  const escape = useEffectEvent(onClose);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const { activeElement } = document;
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        activeElement !== document.body &&
        !panel.current?.contains(activeElement)
      )
        return;
      event.preventDefault();
      escape();
    };
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  }, []);
  // What had the focus before it was called has it again.
  useEffect(() => {
    const node = panel.current;
    return () => {
      const { activeElement } = document;
      if (activeElement === document.body || node?.contains(activeElement))
        from?.focus({ preventScroll: true });
    };
  }, [from]);
  return (
    <section
      ref={panel}
      className="say"
      aria-label="Say something"
      tabIndex={-1}
    >
      <header>
        <Segmented
          label="What it is"
          options={[
            ["feedback", "Feedback"],
            ["question", "A question"],
          ]}
          value={as}
          onChange={(next) => {
            if (next === as) return;
            turnInto(next, about);
            onTurn(next);
          }}
        />
        <IconButton label="Close; what you wrote is kept" onClick={onClose}>
          <span aria-hidden="true">×</span>
        </IconButton>
      </header>
      {isUnknown ? (
        <WhoAreYou before="" onNamed={() => {}} />
      ) : as === "question" ? (
        <AskForm
          about={about}
          list={list}
          onClose={onClose}
          onAsked={(asked) => onSaid(asked, "question")}
          onFailed={onFailed}
        />
      ) : (
        <SayForm
          about={about}
          list={list}
          onClose={onClose}
          onSaid={(said) => onSaid(said, "feedback")}
          onFailed={onFailed}
        />
      )}
    </section>
  );
}

function SayForm({
  about: found,
  list,
  onClose,
  onSaid,
  onFailed,
}: {
  about: AskedAbout | null;
  list: TalkPage | null;
  onClose: () => void;
  onSaid: (said: AskedNow) => void;
  onFailed: (why: string) => void;
}) {
  const name = useYourName(),
    by = list?.you ? undefined : name || undefined;
  const [isOff, setOff] = useState(false);
  const draft = useSayDraft() ?? notSaid(isOff ? null : found);
  const { about } = draft,
    words = draft.words.trim(),
    photos = usePhotos("say");
  const [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const isOpen = useRef(false),
    field = useRef<HTMLTextAreaElement>(null);
  const staysInSight = useStaysInSight(
    field,
    `${draft.words}${trouble}${photos.photos.length || ""}`,
  );
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  useEffect(() => {
    if (trouble) field.current?.focus();
  }, [trouble]);
  /** Nothing is begun, and kept, before there is a word of it. */
  const change = (part: Partial<SayDraft>) => {
    const next = { ...draft, ...part };
    if (!next.about) setOff(true);
    keepSayDraft(next.words ? next : null);
  };
  const reason = isSaving
    ? "Sending…"
    : photos.isReading
      ? readingIt
      : words
        ? undefined
        : "Write it first";
  const fail = (why: string) => {
    setTrouble(why);
    giveBackSayDraft(draft);
    if (!isOpen.current)
      onFailed(`${why} It is kept: open Say something again`);
  };
  async function send() {
    if (reason) return;
    setSaving(true);
    setTrouble("");
    try {
      const result = (await api("questions/say", {
        words,
        about: about
          ? [
              about.of === "record"
                ? about
                : {
                    of: "file",
                    path: about.path,
                    ...(about.line ? { line: about.line } : {}),
                  },
            ]
          : [],
        ...sentPhotos(photos.photos),
        ...(by ? { by } : {}),
      })) as SayResult;
      if ("refused" in result) return fail(result.message);
      const { question, title, already } = result.saved;
      dropSayDraft(draft);
      keepPhotos("say", []);
      if (isOpen.current) onClose();
      onSaid({
        question,
        said: `${already ? "Said before" : "Said"}: ${title}`,
        undo: already
          ? undefined
          : async () => {
              if (sayDraft())
                throw new Error(
                  "you have begun something else. Send or clear that first",
                );
              await takeBackSaid(question, by);
              giveBackSayDraft(draft);
              if (!photosIn("say").length) keepPhotos("say", photos.photos);
            },
      });
    } catch (error) {
      fail(
        `Not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      aria-busy={isSaving}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <PhotoField
        photos={photos}
        isSaving={isSaving}
        beside={
          about && (
            <span className="say-with">
              <span>about {aboutWords(about)}</span>
              <IconButton
                label={`Not about ${aboutWords(about)}`}
                onClick={() => change({ about: null })}
              >
                <span aria-hidden="true">×</span>
              </IconButton>
            </span>
          )
        }
      >
        <textarea
          ref={field}
          className="text-input"
          aria-label="What did you see?"
          placeholder="What did you see?"
          rows={2}
          maxLength={4000}
          value={draft.words}
          readOnly={isSaving}
          onFocus={staysInSight}
          onChange={(event) => change({ words: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
              return;
            event.preventDefault();
            event.stopPropagation();
            void send();
          }}
        />
      </PhotoField>
      {trouble && <p role="alert">{trouble}</p>}
      <div className="answer-actions">
        <span>
          {whoReads(photos.photos.length)}
          {by && ` You are ${by}.`}
        </span>
        <Button
          type="submit"
          look={words ? "primary" : "secondary"}
          reason={reason}
          title={withMod("Enter")}
        >
          Send
        </Button>
      </div>
    </form>
  );
}
