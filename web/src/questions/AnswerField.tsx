// SPDX-License-Identifier: MIT
// Where one says something to a question: the choices that count now, each a
// button that decides, and a field for one's own words. What stands in the
// field goes along with a choice; it can also be said without deciding, or ask
// back.
import { useId, useRef, useState } from "react";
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
  remarkOn,
  useAnswerDraft,
} from "./answer-drafts";
import { answerWords, forWhom, otherOne, type Said } from "./question-words";
import { SaveTrouble } from "./SaveTrouble";
import { useQuestionSave } from "./useQuestionSave";
import { keepYourName, yourName } from "./your-name";

export function AnswerField({
  detail,
  isRemark,
  onWrite,
  onSaved,
  onStale,
  onKeep,
}: {
  detail: QuestionPage;
  /** Something is added: nothing is decided here. */
  isRemark: boolean;
  onWrite: () => void;
  /** Leaves an answer there is as it is. */
  onKeep: (() => void) | undefined;
  onSaved: (said: Said) => void;
  /** It has to be read again. */
  onStale: () => void;
}) {
  const { question, turnsTotal, waitsForYou, waitsFor, turns } = detail;
  const offer = isRemark ? undefined : detail.offer;
  const draft = isRemark ? remarkOn(question) : question;
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const words = useAnswerDraft(draft);
  /** How many answers there were when one began to write. */
  const [began, setBegan] = useState(turnsTotal);
  const [name, setName] = useState(yourName);
  const { isSaving, trouble, send, unask } = useQuestionSave(detail, onStale);
  const write = (next: string) => {
    if (!words) setBegan(turnsTotal);
    keepAnswerDraft(draft, next);
    unask();
  };
  const isNamed = !!detail.you || !!name.trim();

  const by = detail.you ? {} : { by: name.trim() };
  const { total } = detail.talk;
  const saved = (said: Said) => {
    dropAnswerDraft(draft, words);
    onSaved(said);
  };

  function answer(reply: Reply) {
    if (!isNamed) return;
    void send<AnsweredQuestion>(
      "answer",
      { question, reply, seen: turnsTotal, ...by },
      (result) =>
        saved({ ...answerWords(result), turns: result.turn, messages: total }),
    );
  }
  /** Says it without deciding anything. */
  function say(does?: "asks-back") {
    if (!isNamed || !own) {
      field.current?.focus();
      return;
    }
    void send<WrittenMessage>(
      "write",
      { question, words: own, ...(does ? { does } : {}), ...by },
      ({ waitsFor: next, already }) =>
        saved({
          words:
            (does ? "Asked back." : "Added.") +
            (next && (does || next !== waitsFor)
              ? ` Now it waits for ${forWhom(next)}.`
              : ""),
          waitsFor: next,
          turns: turnsTotal,
          messages: total + (already ? 0 : 1),
        }),
    );
  }
  const own = words.trim();
  const isClaim = isRemark && !!detail.resolved?.isClaim && !!waitsFor;
  // Where they were only asked back, what one writes is no answer.
  const isReply = !isRemark && !!waitsForYou && !detail.youDecide;
  const inWords = () => {
    if (isRemark || isReply) say();
    else if (own) answer({ words: own });
    else field.current?.focus();
  };
  const latest = turns[0];
  const you = detail.you ?? name.trim();
  const other = otherOne(detail, you);
  // Their own undo put these words here: that is no news.
  const isNews =
    own &&
    turnsTotal > began &&
    latest &&
    !(latest.takesBack && latest.by.name === you);
  // Whoever it does not wait for has nobody to ask back.
  const asksBack = !!waitsForYou || !waitsFor;
  const reason = !isNamed
    ? "Say who you are first"
    : own
      ? undefined
      : "Write first";
  return (
    <div className="answer-field" aria-busy={isSaving}>
      {isNews && (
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
                aria-disabled={isSaving || !isNamed || undefined}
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
      {!detail.you && (
        <label className="field answer-name">
          <span>Your name</span>
          <input
            className="text-input"
            value={name}
            maxLength={120}
            // What waits for them, and what their word settles, goes by it.
            onBlur={onStale}
            onChange={(event) => {
              setName(event.target.value);
              keepYourName(event.target.value);
              unask();
            }}
          />
          <small>It stands beside what you say in the plan.</small>
        </label>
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
          inWords();
        }}
      />
      <SaveTrouble trouble={trouble} anyway="Change it all the same" />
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
            {isRemark ? "Cancel" : "Keep the answer"}
          </Button>
        )}
        {!isClaim && (
          <Button
            reason={reason}
            onClick={() => say(asksBack ? "asks-back" : undefined)}
          >
            {asksBack
              ? `Ask ${other ?? ""} back`.replace("  ", " ")
              : "Add a remark"}
          </Button>
        )}
        <Button
          look={own ? "primary" : "secondary"}
          reason={reason}
          title={withMod("Enter")}
          onClick={inWords}
        >
          {isClaim
            ? "Write back"
            : isRemark
              ? "Add"
              : isReply
                ? "Reply"
                : detail.youDecide
                  ? "Decide"
                  : "Answer"}
        </Button>
      </div>
    </div>
  );
}
