// SPDX-License-Identifier: MIT
// Where a question is answered: the choices that count now, each a button that
// decides, and a field for one's own words. What stands in the field goes along
// with a choice.
import { useId, useRef, useState } from "react";
import type { Reply } from "../../../src/architecture/question";
import type {
  AnswerResult,
  QuestionPage,
} from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import { answerDraft, keepAnswerDraft } from "./answer-drafts";
import { forWhom } from "./question-words";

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
  onSaved,
  onKeep,
}: {
  detail: QuestionPage;
  /** Leaves an answer there is as it is. */
  onKeep: (() => void) | undefined;
  /** What became of it, in a sentence. */
  onSaved: (said: string) => void;
}) {
  const { question, offer, turnsTotal, waitsForYou, waitsFor, turns } = detail;
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [words, setWords] = useState(() => answerDraft(question));
  /** How many answers there were when one began to write. */
  const [began, setBegan] = useState(turnsTotal);
  const [name, setName] = useState(keptName);
  const [isSaving, setSaving] = useState(false);
  const [trouble, setTrouble] = useState<{
    message: string;
    /** To be saved all the same, though something is built on the one before. */
    anyway?: Reply;
  } | null>(null);
  const write = (next: string) => {
    if (!words) setBegan(turnsTotal);
    setWords(next);
    keepAnswerDraft(question, next);
  };
  const isNamed = !!detail.you || !!name.trim();

  async function answer(reply: Reply, evenIfBuilt = false) {
    if (isSaving || !isNamed) return;
    setSaving(true);
    setTrouble(null);
    try {
      const result = (await api("questions/answer", {
        question,
        reply,
        seen: turnsTotal,
        ...(evenIfBuilt ? { evenIfBuilt } : {}),
        ...(detail.you ? {} : { by: name.trim() }),
      })) as AnswerResult;
      if ("refused" in result) {
        setTrouble({
          message: result.message,
          ...(result.refused === "answer-is-built" ? { anyway: reply } : {}),
        });
        if (result.refused === "conflict") onSaved("");
        return;
      }
      setWords("");
      keepAnswerDraft(question, "");
      const { answer: settled, isSuggestion, waitsFor: next } = result.saved;
      onSaved(
        isSuggestion
          ? `Added as a suggestion.${next ? ` It still waits for ${forWhom(next)}.` : ""}`
          : settled
            ? `Decided: ${settled.title}`
            : "Answered.",
      );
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
                <strong>{choice.title}</strong>
                {detail.answer?.title === choice.title && <em>stands now</em>}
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
        onChange={(event) => write(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
            return;
          event.preventDefault();
          inWords();
        }}
      />
      {trouble && (
        <div className="answer-trouble" role="alert">
          <p>{trouble.message}</p>
          {trouble.anyway && (
            <Button bar onClick={() => void answer(trouble.anyway!, true)}>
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
