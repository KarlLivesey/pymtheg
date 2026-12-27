// SPDX-License-Identifier: MIT
// Where a question is answered: the choices that count now, each a button that
// decides, and a field for one's own words. What stands in the field goes along
// with a choice.
import { useId, useRef, useState } from "react";
import type { Reply } from "../../../src/architecture/question";
import type { AnsweredQuestion } from "../../../src/architecture/questions-change";
import type {
  AnswerResult,
  QuestionPage,
} from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import {
  dropAnswerDraft,
  keepAnswerDraft,
  useAnswerDraft,
} from "./answer-drafts";

const nameKey = "pymtheg-your-name";
function keptName() {
  try {
    return localStorage.getItem(nameKey) ?? "";
  } catch {
    return "";
  }
}

export function AnswerField({
  detail,
  onWrite,
  onSaved,
  onKeep,
}: {
  detail: QuestionPage;
  onWrite: () => void;
  /** Leaves an answer there is as it is. */
  onKeep: (() => void) | undefined;
  /** What became of it; nothing where it has only to be read again. */
  onSaved: (saved?: AnsweredQuestion) => void;
}) {
  const { question, offer, turnsTotal, waitsForYou, waitsFor, turns } = detail;
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const words = useAnswerDraft(question);
  /** How many answers there were when one began to write. */
  const [began, setBegan] = useState(turnsTotal);
  const [name, setName] = useState(keptName);
  const [isSaving, setSaving] = useState(false);
  const [trouble, setTrouble] = useState<{
    message: string;
    /** To be saved all the same, though something is built on the one before:
     * what was asked about, and what stood then. */
    anyway?: { reply: Reply; seen: number; stood: string };
  } | null>(null);
  const write = (next: string) => {
    if (!words) setBegan(turnsTotal);
    keepAnswerDraft(question, next);
    if (trouble?.anyway) setTrouble(null);
  };
  const isNamed = !!detail.you || !!name.trim();

  const stands = JSON.stringify([turnsTotal, detail.answer]);
  // A question about another answer than the one that stands is no longer one.
  const asks =
    trouble?.anyway && trouble.anyway.stood !== stands ? null : trouble;

  async function answer(reply: Reply, seen = turnsTotal, evenIfBuilt = false) {
    if (isSaving || !isNamed) return;
    setSaving(true);
    setTrouble(null);
    try {
      const result = (await api("questions/answer", {
        question,
        reply,
        seen,
        ...(evenIfBuilt ? { evenIfBuilt } : {}),
        ...(detail.you ? {} : { by: name.trim() }),
      })) as AnswerResult;
      if ("refused" in result) {
        setTrouble({
          message: result.message,
          ...(result.refused === "answer-is-built"
            ? { anyway: { reply, seen, stood: stands } }
            : {}),
        });
        if (result.refused === "conflict") onSaved();
        return;
      }
      dropAnswerDraft(question, words);
      onSaved(result.saved);
    } catch (error) {
      setTrouble({
        message: `Not saved: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setSaving(false);
    }
  }
  const own = words.trim();
  const inWords = () => {
    if (own) void answer({ words: own });
    else field.current?.focus();
  };
  const latest = turns[0];
  return (
    <div className="answer-field" aria-busy={isSaving}>
      {own && turnsTotal > began && latest && (
        <p className="answer-news" role="status">
          {latest.by.name} answered while you were writing. Your words are kept.
        </p>
      )}
      {offer && (
        <ul className="answer-choices" aria-label="Choices">
          {offer.choices.map((choice) => (
            <li key={choice.id}>
              <button
                type="button"
                aria-disabled={isSaving || !isNamed || undefined}
                onClick={() =>
                  void answer({
                    choice: choice.id,
                    ...(own ? { words: own } : {}),
                  })
                }
              >
                <strong>{choice.title}</strong>{" "}
                {detail.answer?.choice === choice.id && <em>stands now</em>}{" "}
                {offer.pick?.choice === choice.id && (
                  <em>
                    {offer.by ?? "Whoever asked"} would take this
                    {offer.pick.why && `: ${offer.pick.why}`}
                  </em>
                )}
                {choice.means && <small>{choice.means}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!detail.you && (
        <label className="field answer-name">
          <span>Your name</span>
          <input
            className="text-input"
            value={name}
            maxLength={120}
            onChange={(event) => {
              setName(event.target.value);
              try {
                localStorage.setItem(nameKey, event.target.value);
              } catch {
                // Storage refused: it is asked for again.
              }
            }}
          />
          <small>It stands beside your answer in the plan.</small>
        </label>
      )}
      <label className="sr-only" htmlFor={id}>
        {offer ? "Something else, or a word with a choice" : "Your answer"}
      </label>
      <textarea
        id={id}
        ref={field}
        className="text-input"
        rows={2}
        maxLength={4000}
        placeholder={
          offer
            ? "Something else, in your own words…"
            : "Say it in your own words…"
        }
        value={words}
        readOnly={isSaving}
        onChange={(event) => {
          write(event.target.value);
          onWrite();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
            return;
          event.preventDefault();
          inWords();
        }}
      />
      {asks && (
        <div className="answer-trouble" role="alert">
          <p>{asks.message}</p>
          {asks.anyway && (
            <Button
              bar
              onClick={() => {
                const { reply, seen } = asks.anyway!;
                void answer(reply, seen, true);
              }}
            >
              Change it all the same
            </Button>
          )}
        </div>
      )}
      <div className="answer-actions">
        <span>
          {isSaving
            ? "Saving…"
            : `Goes with the design folder.${offer && own ? " Your words go along with a choice." : ""}`}
        </span>
        {onKeep && (
          <Button
            onClick={() => {
              write("");
              onKeep();
            }}
          >
            Keep the answer
          </Button>
        )}
        <Button
          look={own ? "primary" : "secondary"}
          reason={
            !isNamed ? "Say who you are first" : own ? undefined : "Write first"
          }
          title={withMod("Enter")}
          onClick={inWords}
        >
          {waitsForYou || !waitsFor ? "Decide" : "Answer"}
        </Button>
      </div>
    </div>
  );
}
