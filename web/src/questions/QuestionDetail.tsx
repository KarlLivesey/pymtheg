// SPDX-License-Identifier: MIT
// One question: waiting, it is answered here; answered, the answer is the
// heading, and below it what else was offered and what became of it.
import { useEffect, useId, useRef, useState } from "react";
import type { WrittenMessage } from "../../../src/architecture/questions-change";
import type {
  QuestionPage,
  TakeBackResult,
} from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { moment } from "../home/moment";
import { PhotoDeedsOf } from "../photos/PhotoDeeds";
import { Button } from "../ui/Button";
import { shownItemState } from "../ui/state";
import { isFocusFree } from "../free-focus";
import { AcceptAnswered } from "./AcceptAnswered";
import { AnswerField } from "./AnswerField";
import {
  keepAnswerDraft,
  restoreAnswerDraft,
  useAnswerDraft,
} from "./answer-drafts";
import { begunNow } from "./answer-ways";
import { Choices } from "./Choices";
import { OnlyHere, type Note } from "./OnlyHere";
import { QuestionAround } from "./QuestionAround";
import { QuestionSign } from "./QuestionSign";
import { QuestionTurns } from "./QuestionTurns";
import {
  answerVerb,
  forWhom,
  lastTurn,
  overruledWords,
  seenWords,
  stillSaid,
  whoAsks,
  type Said,
} from "./question-words";
import { SaveTrouble } from "./SaveTrouble";
import { useQuestionSave } from "./useQuestionSave";
import { WhoAreYou } from "./WhoAreYou";
import { useYourName } from "./your-name";

type TakenBack = Extract<TakeBackResult, { saved: unknown }>["saved"];

export function QuestionDetail({
  detail,
  isBrief = false,
  onChanged,
  onEarlier,
  onOpenRecord,
}: {
  detail: QuestionPage;
  /** Only what one answers with, in a place that shows other things too. */
  isBrief?: boolean;
  onChanged: () => void;
  onEarlier: () => void;
  onOpenRecord: (record: string) => void;
}) {
  const { question, title, asked, answer, waitsFor, waitsForYou, stands } =
      detail,
    { turnsTotal, talk } = detail;
  // Home can have one open while the plan behind it has one too.
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [wants, setWants] = useState<"answer" | "remark" | null>(null);
  const draft = useAnswerDraft(question);
  /** Which field is open; what is not sent keeps its own, whoever says
   * something meanwhile. */
  const open =
    wants ?? (draft ? (draft.as === "remark" ? "remark" : "answer") : null);
  const [last, setLast] = useState<Said>();
  const said = last && stillSaid(last, detail);
  // An agent's word that it is resolved leaves the answer standing, and waits
  // for a person to say the same.
  const claim = answer && waitsFor && detail.resolved?.isClaim;
  const isSettled = !!answer && (!waitsFor || !!claim);
  const claimWords = claim && lastTurn(talk)?.words;
  const isRemark = open === "remark";
  // What it is about and nobody has accepted: an answer alone decides none.
  const toDecide = detail.rests.records.filter(
    ({ kind, state }) =>
      kind !== "question" && shownItemState(state, kind).mark === "proposed",
  );
  // Those that were accepted right here, while they are.
  const [pressed, setPressed] = useState<readonly string[]>([]);
  const accepted = pressed.filter((id) =>
    toDecide.every(({ record }) => record !== id),
  ).length;
  // The press goes with what it was on, and so does the one that undoes it.
  const wasAccepted = useRef(accepted);
  useEffect(() => {
    if (accepted === wasAccepted.current) return;
    wasAccepted.current = accepted;
    if (heading.current && isFocusFree(heading.current))
      heading.current.focus();
  }, [accepted]);
  // Everything here is drawn for one person. Until it is known who that is, and
  // read for them, there is nothing to press but to say it.
  const you = detail.readAs,
    name = useYourName();
  const [isRenaming, setRenaming] = useState(false);
  const isAsked = !detail.you && (isRenaming || !name || you !== name);
  const page = useRef<HTMLElement>(null),
    isNaming = useRef(false);
  useEffect(() => {
    if (isAsked || !isNaming.current) return;
    isNaming.current = false;
    (page.current?.querySelector("textarea") ?? heading.current)?.focus();
  }, [isAsked]);
  const isOwn = !!you && asked.by?.name === you;
  // What was answered is read from its heading on: the field is gone.
  useEffect(() => {
    if (last) heading.current?.focus();
  }, [last]);
  // Chosen far down in the list, it is in sight.
  useEffect(() => {
    if (!isBrief) heading.current?.scrollIntoView({ block: "nearest" });
  }, [isBrief]);
  const done = (next: Said) => {
    setLast(next);
    setWants(null);
    onChanged();
  };
  const save = useQuestionSave(detail, draft, onChanged),
    { isSaving, trouble, send } = save;
  const by = detail.you || !you ? {} : { by: you };
  const why = <SaveTrouble trouble={trouble} />;
  const saving = isSaving ? "Saving…" : undefined;
  const undo = () =>
    void send<TakenBack>(
      "take-back",
      { question, seen: turnsTotal, ...by },
      ({ answer: again, waitsFor: next, seenBy }) => {
        const seen = seenWords(seenBy);
        // What was written with a wrong press is there to be sent anew.
        const words = detail.turns[0]?.words;
        if (words)
          restoreAnswerDraft(question, {
            words,
            as: detail.youDecide ? "decision" : "suggestion",
            seen: turnsTotal + 1,
          });
        done({
          ...(again
            ? {
                words: `Taken back. “${again.title}” stands again.${seen}`,
                stood: again.title,
              }
            : { words: `Taken back. It waits for an answer again.${seen}` }),
          waitsFor: next,
          turns: turnsTotal + 1,
          messages: talk.total,
        });
      },
    );
  const agree = () =>
    void send<WrittenMessage>(
      "write",
      { question, does: "resolves", ...by },
      ({ already, waitsFor: next }) =>
        done({
          words: "Resolved.",
          waitsFor: next,
          turns: turnsTotal,
          messages: talk.total + (already ? 0 : 1),
        }),
    );
  /** Its words go into the field that all read, below what stands there. */
  const makePublic = ({ id, words, by: from }: Note) => {
    // What one chose to do stays; else it is added to what is settled.
    const way = open ?? (isSettled ? "remark" : "answer"),
      as = draft?.as ?? (way === "remark" ? "remark" : begunNow(detail, false)),
      stood = draft?.words.trimEnd() ?? "",
      notes = draft?.notes;
    keepAnswerDraft(question, {
      ...draft,
      as,
      seen: draft?.seen ?? turnsTotal,
      words: stood ? `${stood}\n${words}` : words,
      notes: {
        of: [
          ...(notes?.of ?? []),
          { id, whose: from.name === you ? "yours" : `${from.name}’s` },
        ],
        before: notes?.before ?? draft?.words ?? "",
      },
    });
    setWants(isSettled ? way : null);
    requestAnimationFrame(() =>
      page.current
        ?.querySelector<HTMLElement>(".answer-field textarea")
        ?.focus(),
    );
  };
  // Beside what was just said; later it is one of what can be done. Once the
  // plan has it, what is undone is that.
  const isRead = !last || turnsTotal >= last.turns;
  const undoing = !isAsked && isRead && !accepted && detail.canTakeBack && (
    <Button
      bar={!!said}
      reason={saving}
      title="Takes your last answer back"
      onClick={undo}
    >
      {said ? "Undo" : "Undo my answer"}
    </Button>
  );
  const isUndoAbove = !!said || !isSettled;
  const held = detail.holdsUp.total;
  return (
    <PhotoDeedsOf value={isAsked ? null : { by, onChanged }}>
      <article ref={page} className="question-page" aria-labelledby={titleId}>
        <header>
          <p className="question-meta">
            <QuestionSign
              look={waitsForYou ? "yours" : isSettled ? "answered" : "others"}
            />
            {isSettled ? (
              <>
                {!answer.by
                  ? "Decided"
                  : `${answer.by.name} ${answerVerb(answer)}`}
                {answer.agreedWith && ` with ${answer.agreedWith}`}
                {answer.at && (
                  <>
                    {" · "}
                    <time dateTime={answer.at}>{moment(answer.at)}</time>
                  </>
                )}
              </>
            ) : (
              <>
                {whoAsks(asked.by?.name, you, asked.for)}
                {waitsForYou
                  ? isOwn
                    ? ", and it waits for you"
                    : " you"
                  : waitsFor &&
                    !(isOwn && waitsFor === asked.for) &&
                    ` · waits for ${forWhom(waitsFor)}`}
                {asked.at && (
                  <>
                    {" · "}
                    <time dateTime={asked.at}>{moment(asked.at)}</time>
                  </>
                )}
                {stands === "set-aside" && " · set aside"}
              </>
            )}
            {isSettled && detail.resolved && !claim && " · resolved"}
            {held > 0 && (
              <strong> · holds up {counted(held, "record", "records")}</strong>
            )}
          </p>
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {isSettled ? answer.title : title}
          </h2>
          {isSettled && <p className="question-meta">{title}</p>}
          {isSettled && answer.text !== answer.title && (
            <p className="question-text">{answer.text}</p>
          )}
          {detail.overruled && (
            <p className="question-text">
              {overruledWords(detail.overruled, answer?.title, you)}
            </p>
          )}
          {!isSettled && detail.situation && (
            <p className="question-text">
              {detail.situation}
              {detail.situationCut && "…"}
            </p>
          )}
        </header>
        <div className="question-said">
          <p role="status">
            {said}
            {said && last?.warning && (
              <span className="said-warning"> {last.warning}</span>
            )}
          </p>
          {isUndoAbove && undoing}
        </div>
        {!isAsked && isSettled && !open && why}
        {!isAsked &&
          isSettled &&
          stands === "answered" &&
          !claim &&
          !open &&
          answer.by &&
          toDecide.map((one) => (
            <AcceptAnswered
              key={one.record}
              record={one.record}
              revision={detail.revision}
              answered={{
                by: answer.by!.name,
                isAgents: answer.by!.is === "agent",
                ...(answer.by!.passedOnBy
                  ? { passedOnBy: answer.by!.passedOnBy }
                  : {}),
                isTold: !!answer.isTold,
                words: answer.title,
              }}
              you={you}
              onAccepted={() => {
                setPressed((old) => [...new Set([...old, one.record])]);
                onChanged();
              }}
            />
          ))}
        {answer && !isSettled && (
          <p className="question-meta">Until then “{answer.title}” stands.</p>
        )}
        {claim && (
          <div>
            <p>{detail.resolved?.by.name} says it is resolved.</p>
            {claimWords && <p className="question-text">{claimWords}</p>}
          </div>
        )}
        {!isSettled && turnsTotal + talk.total > 0 && (
          <QuestionTurns
            question={question}
            detail={detail}
            onEarlier={onEarlier}
            you={you}
          />
        )}
        {isAsked && !isSettled && detail.offer && (
          <Choices title="The choices" choices={detail.offer.choices} />
        )}
        {stands !== "set-aside" &&
          (isAsked ? (
            <WhoAreYou
              before={name}
              onNamed={() => {
                isNaming.current = true;
                setRenaming(false);
              }}
            />
          ) : isSettled && !open ? (
            <div className="question-actions">
              {claim && (
                <Button look="primary" reason={saving} onClick={agree}>
                  Yes, resolved
                </Button>
              )}
              <Button reason={saving} onClick={() => setWants("remark")}>
                {claim ? "Write back" : "Add something"}
              </Button>
              <Button reason={saving} onClick={() => setWants("answer")}>
                Change the answer
              </Button>
              {!isUndoAbove && undoing}
            </div>
          ) : (
            <AnswerField
              key={`${question} ${isRemark}`}
              detail={detail}
              isRemark={isRemark}
              onKeep={isSettled || isRemark ? () => setWants(null) : undefined}
              onWrite={() => setWants(isRemark ? "remark" : "answer")}
              onSaved={done}
              save={save}
              by={by}
              trouble={why}
            />
          ))}
        {!isBrief && (
          <OnlyHere
            key={question}
            detail={detail}
            you={you}
            by={isAsked ? undefined : by}
            used={draft?.notes?.of.map((note) => note.id) ?? []}
            onChanged={onChanged}
            onEarlier={onEarlier}
            onMakePublic={stands === "set-aside" ? undefined : makePublic}
          />
        )}
        {stands !== "set-aside" && !detail.you && !isAsked && (
          <p className="question-meta">
            as {you} ·{" "}
            <button
              type="button"
              className="text-link"
              aria-label="Change who you are"
              disabled={isSaving}
              onClick={() => {
                setWants(null);
                setRenaming(true);
              }}
            >
              Change
            </button>
          </p>
        )}
        {!isBrief && (
          <QuestionAround
            detail={detail}
            isSettled={isSettled}
            isChanging={open === "answer"}
            onEarlier={onEarlier}
            onOpenRecord={onOpenRecord}
          />
        )}
      </article>
    </PhotoDeedsOf>
  );
}
