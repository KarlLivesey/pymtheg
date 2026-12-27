// SPDX-License-Identifier: MIT
// Where one says something to a question: the choices that count now, each a
// button that decides, and a field for one's own words. What stands in the
// field goes along with a choice; it can also be said without deciding, or ask
// back (answer-ways.ts).
import { useId, useRef, type ReactNode } from "react";
import type { Reply } from "../../../src/architecture/question";
import type {
  AnsweredQuestion,
  WrittenMessage,
} from "../../../src/architecture/questions-change";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import {
  dropAnswerDraft,
  keepAnswerDraft,
  useAnswerDraft,
} from "./answer-drafts";
import { begunNow, waysOf, type Way } from "./answer-ways";
import { answerWords, forWhom, type Said } from "./question-words";
import type { QuestionSave } from "./useQuestionSave";

export function AnswerField({
  detail,
  isRemark,
  save: { isSaving, send, unask },
  by,
  trouble,
  onWrite,
  onSaved,
  onKeep,
}: {
  detail: QuestionPage;
  /** Something is added: nothing is decided here. */
  isRemark: boolean;
  save: QuestionSave;
  /** Who says it, where Git does not. */
  by: { by?: string };
  /** Why the last was not saved, by the buttons. */
  trouble: ReactNode;
  onWrite: () => void;
  onSaved: (said: Said) => void;
  /** Leaves an answer there is as it is. */
  onKeep: (() => void) | undefined;
}) {
  const { question, turnsTotal, waitsFor, turns, talk } = detail;
  const offer = isRemark ? undefined : detail.offer;
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = useAnswerDraft(question);
  const words = draft?.words ?? "",
    own = words.trim();
  // Nothing but blanks is not begun yet.
  const begun = own && draft ? draft.as : begunNow(detail, isRemark);
  const write = (next: string) => {
    keepAnswerDraft(question, {
      as: begun,
      seen: own && draft ? draft.seen : turnsTotal,
      words: next,
    });
    unask();
  };
  const saved = (said: Said) => {
    dropAnswerDraft(question, draft);
    onSaved(said);
  };

  function answer(reply: Reply) {
    void send<AnsweredQuestion>(
      "answer",
      { question, reply, seen: turnsTotal, ...by },
      (result) =>
        saved({
          ...answerWords(result),
          turns: result.turn,
          messages: talk.total,
        }),
    );
  }
  /** Says it without deciding anything. */
  function say(asksBack: boolean) {
    void send<WrittenMessage>(
      "write",
      {
        question,
        words: own,
        ...(asksBack ? { does: "asks-back" } : {}),
        ...by,
      },
      ({ waitsFor: next, already }) =>
        saved({
          words:
            (asksBack ? "Asked back." : "Added.") +
            (next && (asksBack || next !== waitsFor)
              ? ` Now it waits for ${forWhom(next)}.`
              : ""),
          waitsFor: next,
          turns: turnsTotal,
          messages: talk.total + (already ? 0 : 1),
        }),
    );
  }
  const take = ({ does }: Way) => {
    if (!own) field.current?.focus();
    else if (does === "answer") answer({ words: own });
    else say(does === "asks-back");
  };
  const [first, beside] = waysOf(detail, begun);
  const latest = turns[0];
  const saving = isSaving ? "Saving…" : undefined;
  const reason = saving ?? (own ? undefined : "Write first");
  return (
    <div className="answer-field" aria-busy={isSaving}>
      {own && draft && turnsTotal > draft.seen && latest && (
        <p className="answer-news" role="status">
          {latest.by.name}{" "}
          {latest.takesBack ? "took an answer back" : "answered"} while you were
          writing. Your words are kept.
        </p>
      )}
      {offer && (
        <ul className="answer-choices" aria-label="Choices">
          {offer.choices.map((choice) => (
            <li key={choice.id}>
              <button
                type="button"
                aria-disabled={isSaving || undefined}
                onClick={() =>
                  answer({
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
      <label className="sr-only" htmlFor={id}>
        {isRemark
          ? "What you want to add"
          : offer
            ? "Something else, or a word with a choice"
            : "Your answer"}
      </label>
      <textarea
        id={id}
        ref={field}
        className="text-input"
        rows={2}
        maxLength={4000}
        placeholder={
          isRemark
            ? "It decides nothing…"
            : offer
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
          take(first);
        }}
      />
      {trouble}
      <div className="answer-actions">
        <span>
          {isSaving
            ? "Saving…"
            : `Goes with the design folder.${offer && own ? " Your words go along with a choice." : ""}`}
        </span>
        {onKeep && (
          <Button
            reason={saving}
            onClick={() => {
              write("");
              onKeep();
            }}
          >
            {isRemark ? "Cancel" : "Keep the answer"}
          </Button>
        )}
        {beside && (
          <Button reason={reason} onClick={() => take(beside)}>
            {beside.label}
          </Button>
        )}
        <Button
          look={own ? "primary" : "secondary"}
          reason={reason}
          title={withMod("Enter")}
          onClick={() => take(first)}
        >
          {first.label}
        </Button>
      </div>
    </div>
  );
}
