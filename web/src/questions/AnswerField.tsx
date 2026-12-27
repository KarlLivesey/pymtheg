// SPDX-License-Identifier: MIT
// Where one says something to a question: the choices that count now, each a
// button that decides, and a field for one's own words. What stands in the
// field goes along with a choice; it can also be said without deciding, or ask
// back (answer-ways.ts).
import { useId, useRef, useState, type ReactNode } from "react";
import type { Reply } from "../../../src/architecture/question";
import type {
  AnsweredQuestion,
  WrittenMessage,
} from "../../../src/architecture/questions-change";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import type { Shared } from "../../../src/architecture/questions-drafts";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import {
  dropAnswerDraft,
  keepAnswerDraft,
  useAnswerDraft,
} from "./answer-drafts";
import { begunNow, waysOf, type Way } from "./answer-ways";
import { answerWords, forWhom, type Said } from "./question-words";
import { useStaysInSight } from "./in-sight";
import type { QuestionSave } from "./useQuestionSave";

export function AnswerField({
  detail,
  isRemark,
  save: { isSaving, send },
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
  const [isLeft, setLeft] = useState(false);
  const draft = useAnswerDraft(question);
  const words = draft?.words ?? "",
    own = words.trim();
  const staysInSight = useStaysInSight(field, words);
  // Nothing but blanks is not begun yet.
  const begun = own && draft ? draft.as : begunNow(detail, isRemark);
  // Words that were only here: those notes go once these are said.
  const kept = own ? draft?.notes : undefined,
    here = detail.onlyHereIds ?? detail.onlyHere?.map((note) => note.id);
  // One that was thrown away meanwhile is not named any more.
  const of = (kept?.of ?? []).filter((note) => here?.includes(note.id));
  const notes = kept && of.length ? { ...kept, of } : undefined;
  const write = (next: string) => {
    setLeft(false);
    keepAnswerDraft(question, {
      ...(next.trim() && kept ? { notes: kept } : {}),
      as: begun,
      seen: own && draft ? draft.seen : turnsTotal,
      words: next,
    });
  };
  const saved = (said: Said) => {
    dropAnswerDraft(question, draft);
    onSaved(said);
  };

  const answered = (result: AnsweredQuestion) =>
    saved({
      ...answerWords(result),
      turns: result.turn,
      messages: talk.total,
    });
  const wrote = (
    asksBack: boolean,
    { waitsFor: next, already }: WrittenMessage,
  ) =>
    saved({
      words:
        (asksBack ? "Asked back." : "Added.") +
        (next && (asksBack || next !== waitsFor)
          ? ` Now it waits for ${forWhom(next)}.`
          : ""),
      waitsFor: next,
      turns: turnsTotal,
      messages: talk.total + (already ? 0 : 1),
    });
  /** Says what is in the field, and the notes it is from are gone with that. */
  const share = (as: Way["does"], choice?: string) =>
    void send<Shared>(
      "share",
      {
        question,
        words: own,
        as,
        ...(choice === undefined ? {} : { choice }),
        drafts: of.map(({ id: one }) => one),
        seen: turnsTotal,
        ...by,
      },
      (shared) => {
        if (shared.answer) answered(shared.answer);
        else if (shared.remark) wrote(as === "asks-back", shared.remark);
      },
    );
  function answer(reply: Reply) {
    if (notes) return share("answer", reply.choice);
    void send<AnsweredQuestion>(
      "answer",
      { question, reply, seen: turnsTotal, ...by },
      answered,
    );
  }
  /** Says it without deciding anything. */
  function say(does: "remark" | "asks-back") {
    if (notes) return share(does);
    void send<WrittenMessage>(
      "write",
      {
        question,
        words: own,
        ...(does === "asks-back" ? { does } : {}),
        ...by,
      },
      (result) => wrote(does === "asks-back", result),
    );
  }
  const take = ({ does }: Way) => {
    if (!own) field.current?.focus();
    else if (does === "answer") answer({ words: own });
    else say(does);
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
                {detail.answer?.choice === choice.id && <em>stands now</em>}
                {detail.answer?.choice === choice.id &&
                  offer.pick?.choice === choice.id &&
                  " · "}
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
      {notes && (
        <div className="from-only-here">
          <p id={`${id}-from`}>
            <strong>
              From “Only here”:{" "}
              {new Intl.ListFormat("en").format(
                new Set(notes.of.map(({ whose }) => whose)),
              )}
              .
            </strong>{" "}
            Change it as you like: what stands here is what all will read. Then{" "}
            {notes.of.length === 1 ? "the note is" : "these notes are"} thrown
            away.
          </p>
          <Button
            reason={saving}
            onClick={() => {
              keepAnswerDraft(question, {
                as: begun,
                seen: turnsTotal,
                words: notes.before,
              });
              setLeft(true);
              // Once the words about it are there, to be read with it.
              requestAnimationFrame(() => field.current?.focus());
            }}
          >
            Leave it only here
          </Button>
        </div>
      )}
      {isLeft && !notes && (
        <p id={`${id}-from`} className="question-meta">
          It stays only here.
        </p>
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
        aria-describedby={notes || isLeft ? `${id}-from` : undefined}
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
        onFocus={staysInSight}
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
            : `All who have the project ${notes ? "will read" : "read"} it.${offer && own ? " Your words go along with a choice." : ""}`}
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
