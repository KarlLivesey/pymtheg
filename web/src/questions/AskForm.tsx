// SPDX-License-Identifier: MIT
// Asking, from wherever one is: a sentence and Enter. What else can be said
// with it is behind one press, and one stays where one was.
import { useEffect, useId, useRef, useState } from "react";
import type { Ask } from "../../../src/architecture/question";
import type {
  AskResult,
  TalkPage,
  WithdrawResult,
} from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { sentPhotos, usePhotos } from "../photos/chosen-photos";
import { PhotoField } from "../photos/PhotoField";
import { WhoReads } from "./WhoReads";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { asked, askDrafts, notBegun, type AskDraft } from "./ask-draft";
import { answerDrafts, leftPhotos } from "./answer-drafts";
import { aboutWords, type AskedAbout } from "./asked-about";
import { forWhom, photosLeftWords } from "./question-words";
import { useYourName } from "./your-name";
import "./questions.css";

const kinds = ["agent", "person", "anyone"];
/** Fewer are no choice; the first press on "Add" gives both. */
const fewest = 2,
  most = 10;

export interface AskedNow {
  /** What became of it, in a sentence. */
  said: string;
  question: string;
  /** Takes it back, or says why not. Not for one that was there already, with
   * all that was said to it. */
  undo: (() => Promise<void>) | undefined;
}

/** Takes back what was just asked: nothing waits for it any more. */
export async function withdrawAsked(question: string, by: string | undefined) {
  const result = (await api("questions/withdraw", {
    question,
    ...(by ? { by } : {}),
  })) as WithdrawResult;
  if ("refused" in result) throw new Error(result.message);
}

export function AskForm({
  about: found,
  list,
  onClose,
  onAsked,
  onFailed,
}: {
  about: AskedAbout | null;
  /** The questions as last read: who is known here, and who one is. */
  list: TalkPage | null;
  /** Closes this dialog, and none that was opened after it. */
  onClose: () => void;
  onAsked: (asked: AskedNow) => void;
  /** It was closed, and what was sent from it was not asked. */
  onFailed: (why: string) => void;
}) {
  const id = useId();
  const name = useYourName();
  const by = list?.you ? undefined : name || undefined;
  // One that was begun elsewhere is about what it was begun about.
  const begun = notBegun(found),
    draft = askDrafts.useDraft(asked) ?? begun;
  const { about } = draft,
    photos = usePhotos(askDrafts, asked, () => begun);
  /** Open from the start where there is something in it. */
  const [hadMore] = useState(
    !!draft.situation || draft.choices.length > 0 || draft.waits,
  );
  const [isSaving, setSaving] = useState(false);
  const [trouble, setTrouble] = useState("");
  const isOpen = useRef(false),
    question = useRef<HTMLInputElement>(null);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  // The form was locked while it was sent, and lost the focus.
  useEffect(() => {
    if (trouble) question.current?.focus();
  }, [trouble]);
  const fail = (why: string) => {
    setTrouble(why);
    if (!isOpen.current)
      onFailed(
        askDrafts.now(asked) === draft
          ? `${why} It is kept: open Say something again`
          : `${why} You asked: “${title}”`,
      );
  };
  const change = (part: Partial<AskDraft>) => {
    askDrafts.keep(asked, { ...draft, key: crypto.randomUUID(), ...part });
  };
  const choices = draft.choices.filter((one) => one.title.trim());
  const title = draft.words.trim();
  const reason = isSaving
    ? "Asking…"
    : photos.reason
      ? photos.reason
      : !title
        ? "Write the question first"
        : choices.length === 1
          ? "One choice is none: write another, or take it out"
          : undefined;
  async function send() {
    if (reason) return;
    setSaving(true);
    setTrouble("");
    const ask: Partial<Ask> = {
      title,
      situation: draft.situation.trim(),
      for: draft.target,
      ...(choices.length
        ? {
            choices: choices.map(({ title: one, means }) => ({
              title: one.trim(),
              ...(means.trim() ? { means: means.trim() } : {}),
            })),
          }
        : {}),
      ...(about ? { about: [about] } : {}),
      ...(draft.waits && about?.of === "record" ? { meanwhile: "waits" } : {}),
    };
    try {
      const result = (await api("questions/ask", {
        ask,
        key: draft.key,
        ...sentPhotos(photos.photos),
        ...(by ? { by } : {}),
      })) as AskResult;
      if ("refused" in result) return fail(result.message);
      const { question, waitsFor, already, isOver, holdsUp, photosLeft } =
        result.saved;
      askDrafts.drop(asked, draft);
      // They wait where they can be sent as a message.
      if (photosLeft !== undefined)
        answerDrafts.giveBack(question, leftPhotos(draft, 0));
      // Another may stand in its place by now.
      if (isOpen.current) onClose();
      onAsked({
        question,
        undo: already ? undefined : () => withdrawAsked(question, by),
        said:
          `${already ? "Asked before" : "Asked"}: ${question}. It waits for ${isOver ? "nobody any more" : forWhom(waitsFor)}` +
          (holdsUp
            ? `, and ${holdsUp === 1 ? "1 record waits" : `${holdsUp} records wait`} for it.`
            : ".") +
          (photosLeft === undefined
            ? ""
            : ` ${photosLeftWords(photosLeft)} They are in its field.`),
      });
    } catch (error) {
      fail(
        `Not asked: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
    }
  }
  // Whom the draft is for is always among them: what is shown is sent.
  const targets = new Set([
    ...kinds,
    ...(list?.names ?? []).filter((one) => one !== (list?.you ?? name)),
    draft.target,
  ]);
  const setChoice = (at: number, part: Partial<AskDraft["choices"][number]>) =>
    change({
      choices: draft.choices.map((one, i) =>
        i === at ? { ...one, ...part } : one,
      ),
    });
  return (
    <form
      className="ask"
      aria-busy={isSaving}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <PhotoField photos={photos} isSaving={isSaving}>
        <fieldset className="ask-fields" disabled={isSaving}>
          <label className="field">
            <span>Your question</span>
            <input
              ref={question}
              className="text-input"
              value={draft.words}
              maxLength={240}
              autoComplete="off"
              onChange={(event) => change({ words: event.target.value })}
            />
          </label>
          <div className="ask-with">
            <label htmlFor={id}>For</label>
            <select
              id={id}
              className="text-input"
              value={draft.target}
              onChange={(event) => change({ target: event.target.value })}
            >
              {[...targets].map((one) => (
                <option key={one} value={one}>
                  {forWhom(one)}
                </option>
              ))}
            </select>
            {about && (
              <span className="ask-about">
                about <code>{aboutWords(about)}</code>
                <IconButton
                  label={`Not about ${aboutWords(about)}`}
                  onClick={() => change({ about: null, waits: false })}
                >
                  <span aria-hidden="true">×</span>
                </IconButton>
              </span>
            )}
          </div>
          <details open={hadMore}>
            <summary>Say more, or offer choices</summary>
            <div className="ask-more">
              <label className="field">
                <span>What helps to answer it</span>
                <textarea
                  className="text-input"
                  rows={3}
                  maxLength={6000}
                  value={draft.situation}
                  onChange={(event) =>
                    change({ situation: event.target.value })
                  }
                />
              </label>
              {draft.choices.map((one, at) => (
                <fieldset key={at} className="ask-choice">
                  <legend className="sr-only">Choice {at + 1}</legend>
                  <input
                    className="text-input"
                    aria-label={`Choice ${at + 1}`}
                    placeholder={`Choice ${at + 1}`}
                    maxLength={240}
                    value={one.title}
                    onChange={(event) =>
                      setChoice(at, { title: event.target.value })
                    }
                  />
                  <input
                    className="text-input"
                    aria-label={`What choice ${at + 1} means`}
                    placeholder="What it means"
                    maxLength={600}
                    value={one.means}
                    onChange={(event) =>
                      setChoice(at, { means: event.target.value })
                    }
                  />
                  <IconButton
                    label={`Take choice ${at + 1} out`}
                    onClick={() =>
                      change({
                        choices: draft.choices.filter((_, i) => i !== at),
                      })
                    }
                  >
                    <span aria-hidden="true">×</span>
                  </IconButton>
                </fieldset>
              ))}
              {draft.choices.length < most && (
                <Button
                  type="button"
                  onClick={() =>
                    change({
                      choices: [
                        ...draft.choices,
                        ...Array.from(
                          { length: draft.choices.length ? 1 : fewest },
                          () => ({ title: "", means: "" }),
                        ),
                      ],
                    })
                  }
                >
                  Add {draft.choices.length ? "a choice" : "choices"}
                </Button>
              )}
              {about?.of === "record" && (
                <label className="ask-waits">
                  <input
                    type="checkbox"
                    checked={draft.waits}
                    onChange={(event) =>
                      change({ waits: event.target.checked })
                    }
                  />
                  <span>{about.id} waits until this is answered</span>
                </label>
              )}
            </div>
          </details>
        </fieldset>
      </PhotoField>
      {trouble && <p role="alert">{trouble}</p>}
      <div className="answer-actions">
        <span>
          <WhoReads photos={photos.photos.length} />
          {by && ` You are ${by}.`}
        </span>
        {/* Enter in a field asks. */}
        <Button
          type="submit"
          look={title ? "primary" : "secondary"}
          reason={reason}
        >
          Ask
        </Button>
      </div>
    </form>
  );
}
