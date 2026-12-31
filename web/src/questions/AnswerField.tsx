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
import type { PhotosUnder } from "../../../src/architecture/photos-under";
import { sentPhotos, usePhotos } from "../photos/chosen-photos";
import { PhotoField } from "../photos/PhotoField";
import { WhoReads } from "./WhoReads";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import {
  answerDrafts,
  dropAnswerDraft,
  keepAnswerDraft,
  leftPhotos,
  type Draft,
  useAnswerDraft,
} from "./answer-drafts";
import { begunNow, waysOf, type Way } from "./answer-ways";
import {
  answerWords,
  forWhom,
  photosLeftWords,
  type Said,
} from "./question-words";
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
  const photos = usePhotos<Draft>(answerDrafts, question, () => ({
    as: begunNow(detail, isRemark),
    seen: turnsTotal,
    words: "",
  }));
  const words = draft?.words ?? "",
    own = words.trim(),
    many = photos.photos.length,
    isBegun = !!own || many > 0,
    along = sentPhotos(photos.photos);
  const staysInSight = useStaysInSight(field, `${words}${many || ""}`);
  // Nothing but blanks is not begun yet.
  const begun = isBegun && draft ? draft.as : begunNow(detail, isRemark);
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
      seen: isBegun && draft ? draft.seen : turnsTotal,
      words: next,
      photos: photos.photos,
    });
  };
  const saved = (said: Said) => {
    dropAnswerDraft(question, draft);
    onSaved(said);
  };

  /** The answer counts, also where its photos did not go along: they stay in
   * the field, to be sent as a message. */
  const answered = (result: AnsweredQuestion & PhotosUnder) => {
    const left = result.photosLeft,
      said = answerWords(result);
    saved({
      ...said,
      ...(left === undefined
        ? {}
        : {
            words: "The answer is saved.",
            warning: photosLeftWords(left),
          }),
      turns: result.turn,
      messages: talk.total + (result.photos ? 1 : 0),
    });
    if (left !== undefined)
      answerDrafts.giveBack(question, leftPhotos(draft, result.turn));
  };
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
        ...along,
        ...by,
      },
      (shared) => {
        if (shared.answer) answered(shared.answer);
        else if (shared.remark) wrote(as === "asks-back", shared.remark);
      },
    );
  function answer(reply: Reply) {
    if (notes) return share("answer", reply.choice);
    void send<AnsweredQuestion & PhotosUnder>(
      "answer",
      { question, reply, seen: turnsTotal, ...along, ...by },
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
        ...(own ? { words: own } : {}),
        ...(does === "asks-back" ? { does } : {}),
        ...along,
        ...by,
      },
      (result) => wrote(does === "asks-back", result),
    );
  }
  const saving = isSaving ? "Saving…" : photos.reason;
  /** A photo says something by itself, and decides nothing. */
  const reasonFor = (does: Way["does"]) =>
    saving ?? (own || (many && does !== "answer") ? undefined : "Write first");
  const take = ({ does }: Way) => {
    if (reasonFor(does)) field.current?.focus();
    else if (does === "answer") answer({ words: own });
    else say(does);
  };
  const [first, beside] = waysOf(detail, begun);
  const isReady = ({ does }: Way) => !!own || (many > 0 && does !== "answer");
  const latest = turns[0];
  return (
    <div className="answer-field" aria-busy={isSaving}>
      {isBegun && draft && turnsTotal > draft.seen && latest && (
        <p className="answer-news" role="status">
          {latest.by.name}{" "}
          {latest.takesBack ? "took an answer back" : "answered"} while you were
          writing. What you have here is kept.
        </p>
      )}
      {offer && (
        <ul className="answer-choices" aria-label="Choices">
          {offer.choices.map((choice) => (
            <li key={choice.id}>
              <button
                type="button"
                aria-disabled={!!saving || undefined}
                onClick={() =>
                  !saving &&
                  answer({
                    choice: choice.id,
                    ...(own ? { words: own } : {}),
                  })
                }
              >
                <strong>{choice.title}</strong>{" "}
                {detail.answer?.choice === choice.id && <em>stands now</em>}
                {choice.means && <small>{choice.means}</small>}
                {offer.pick?.choice === choice.id && (
                  <em className="answer-pick">
                    {offer.by ?? "Whoever asked"} would take this
                    {offer.pick.why && `: ${offer.pick.why}`}
                  </em>
                )}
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
                photos: photos.photos,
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
      <PhotoField photos={photos} isSaving={isSaving}>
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
                ? "Or say it in your own words…"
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
      </PhotoField>
      {trouble}
      <div className="answer-actions">
        <span>
          {isSaving ? (
            "Saving…"
          ) : (
            <WhoReads
              photos={many}
              isYetTo={!!notes}
              withChoice={!!offer && isBegun}
            />
          )}
        </span>
        {onKeep && (
          <Button
            reason={saving}
            onClick={() => {
              dropAnswerDraft(question, draft);
              onKeep();
            }}
          >
            {isRemark ? "Cancel" : "Keep the answer"}
          </Button>
        )}
        {beside && (
          <Button reason={reasonFor(beside.does)} onClick={() => take(beside)}>
            {beside.label}
          </Button>
        )}
        <Button
          look={isReady(first) ? "primary" : "secondary"}
          reason={reasonFor(first.does)}
          title={withMod("Enter")}
          onClick={() => take(first)}
        >
          {first.label}
        </Button>
      </div>
    </div>
  );
}
