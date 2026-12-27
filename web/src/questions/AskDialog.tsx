// SPDX-License-Identifier: MIT
// Asking, from wherever one is: a sentence and Enter. What else can be said
// with it is behind one press, and one stays where one was.
import { useId, useState } from "react";
import type { Ask } from "../../../src/architecture/question";
import type {
  AskResult,
  QuestionsPage,
  WithdrawResult,
} from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { askDraft, keepAskDraft, type AskDraft } from "./ask-draft";
import { aboutWords, type AskedAbout } from "./asked-about";
import { forWhom } from "./question-words";
import { WhoAreYou } from "./WhoAreYou";
import { useYourName } from "./your-name";
import "./questions.css";

const kinds = ["agent", "person", "anyone"];
/** Fewer are no choice; the first press on "Add" gives both. */
const fewest = 2,
  most = 10;

interface AskedNow {
  /** What became of it, in a sentence. */
  said: string;
  question: string;
  by: string | undefined;
}

/** Takes back what was just asked: nothing waits for it any more. */
export async function withdrawAsked(question: string, by: string | undefined) {
  const result = (await api("questions/withdraw", {
    question,
    ...(by ? { by } : {}),
  })) as WithdrawResult;
  if ("refused" in result) throw new Error(result.message);
}

export function AskDialog({
  about: found,
  list,
  onClose,
  onAsked,
}: {
  about: AskedAbout | null;
  /** The questions as last read: who is known here, and who one is. */
  list: QuestionsPage | null;
  onClose: () => void;
  onAsked: (asked: AskedNow) => void;
}) {
  const id = useId();
  const name = useYourName();
  const by = list?.you ? undefined : name;
  const [draft, setDraft] = useState(() => {
    const kept = askDraft();
    // One that was begun elsewhere is about what it was begun about.
    return kept.title || kept.situation ? kept : { ...kept, about: found };
  });
  const { about } = draft;
  /** Open from the start where there is something in it. */
  const [hadMore] = useState(
    !!draft.situation || draft.choices.length > 0 || draft.waits,
  );
  const [isSaving, setSaving] = useState(false);
  const [trouble, setTrouble] = useState("");
  const change = (part: Partial<AskDraft>) => {
    const next = { ...draft, ...part };
    setDraft(next);
    keepAskDraft(next);
  };
  const choices = draft.choices.filter((one) => one.title.trim());
  const title = draft.title.trim();
  const reason = isSaving
    ? "Asking…"
    : !title
      ? "Write the question first"
      : choices.length === 1
        ? "One choice is none: write another, or take it out"
        : undefined;
  if (by === "")
    return (
      <Dialog title="Ask" onClose={onClose}>
        <WhoAreYou before="" onNamed={() => {}} />
      </Dialog>
    );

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
        ...(by ? { by } : {}),
      })) as AskResult;
      if ("refused" in result) return setTrouble(result.message);
      const { question, waitsFor, already, holdsUp } = result.saved;
      keepAskDraft(null);
      onClose();
      onAsked({
        question,
        by,
        said:
          `${already ? "Asked before" : "Asked"}: ${question}. It waits for ${forWhom(waitsFor)}` +
          (holdsUp
            ? `, and ${holdsUp === 1 ? "1 record waits" : `${holdsUp} records wait`} for it.`
            : "."),
      });
    } catch (error) {
      setTrouble(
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
    <Dialog
      title="Ask"
      onClose={onClose}
      actions={
        <Button
          look={title ? "primary" : "secondary"}
          reason={reason}
          onClick={() => void send()}
        >
          Ask
        </Button>
      }
    >
      <form
        className="ask"
        aria-busy={isSaving}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label className="field">
          <span>Your question</span>
          <input
            className="text-input"
            value={draft.title}
            maxLength={240}
            autoComplete="off"
            readOnly={isSaving}
            onChange={(event) => change({ title: event.target.value })}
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
                onChange={(event) => change({ situation: event.target.value })}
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
                  onChange={(event) => change({ waits: event.target.checked })}
                />
                <span>{about.id} waits until this is answered</span>
              </label>
            )}
          </div>
        </details>
        {trouble && <p role="alert">{trouble}</p>}
        {by && <p className="question-meta">as {by}</p>}
        {/* Enter in a field asks. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
