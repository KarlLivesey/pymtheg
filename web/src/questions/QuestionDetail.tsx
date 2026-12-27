// SPDX-License-Identifier: MIT
// One question: waiting, it is answered here; answered, the answer is the
// heading, and below it what else was offered and what became of it.
import { useEffect, useRef, useState } from "react";
import type { WrittenMessage } from "../../../src/architecture/questions-change";
import type { Resting } from "../../../src/architecture/questions-read";
import type {
  QuestionPage,
  TakeBackResult,
} from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { moment } from "../home/since-sentence";
import { Button } from "../ui/Button";
import { shownState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { AnswerField } from "./AnswerField";
import { restoreAnswerDraft, useAnswerDraft } from "./answer-drafts";
import { QuestionSign } from "./QuestionSign";
import { QuestionTurns } from "./QuestionTurns";
import { forWhom, stillSaid, whoAsks, type Said } from "./question-words";
import { SaveTrouble } from "./SaveTrouble";
import { useQuestionSave } from "./useQuestionSave";
import { WhoAreYou } from "./WhoAreYou";
import { useYourName } from "./your-name";

type TakenBack = Extract<TakeBackResult, { saved: unknown }>["saved"];

export function QuestionDetail({
  detail,
  onChanged,
  onEarlier,
  onOpenRecord,
}: {
  detail: QuestionPage;
  onChanged: () => void;
  onEarlier: () => void;
  onOpenRecord: (record: string) => void;
}) {
  const { question, title, asked, answer, waitsFor, waitsForYou, stands } =
      detail,
    { turnsTotal, talk } = detail;
  const heading = useRef<HTMLHeadingElement>(null);
  const [wants, setWants] = useState<"answer" | "remark" | null>(null);
  const draft = useAnswerDraft(question);
  /** Which field is open; words that are not sent keep theirs, whoever says
   * something meanwhile. */
  const open =
    wants ?? (draft ? (draft.as === "remark" ? "remark" : "answer") : null);
  const [last, setLast] = useState<Said>();
  const said = last && stillSaid(last, detail);
  // An agent's word that it is resolved leaves the answer standing, and waits
  // for a person to say the same.
  const claim = answer && waitsFor && detail.resolved?.isClaim;
  const isSettled = !!answer && (!waitsFor || !!claim);
  const claimWords = claim && talk.messages[0]?.words;
  const isRemark = open === "remark";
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
    heading.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const done = (next: Said) => {
    setLast(next);
    setWants(null);
    onChanged();
  };
  const save = useQuestionSave(detail, onChanged),
    { isSaving, trouble, send } = save;
  const by = detail.you || !you ? {} : { by: you };
  const why = <SaveTrouble trouble={trouble} />;
  const saving = isSaving ? "Saving…" : undefined;
  const undo = () =>
    void send<TakenBack>(
      "take-back",
      { question, seen: turnsTotal, ...by },
      ({ answer: again, waitsFor: next }) => {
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
                words: `Taken back. “${again.title}” stands again.`,
                stood: again.title,
              }
            : { words: "Taken back. It waits for an answer again." }),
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
  // Beside what was just said; later it is one of what can be done.
  const isRead = !last || turnsTotal >= last.turns;
  const undoing = !isAsked && isRead && detail.canTakeBack && (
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
  const others =
    isSettled && open !== "answer"
      ? (detail.offer?.choices ?? []).filter((one) => one.id !== answer.choice)
      : [];
  const held = detail.holdsUp.total;
  const files = [asked, ...detail.turns].flatMap((one) =>
    (one.about ?? []).flatMap((about) =>
      about.of === "file" && typeof about.path === "string"
        ? [
            about.path +
              (typeof about.line === "number" ? `, line ${about.line}` : ""),
          ]
        : [],
    ),
  );
  return (
    <article
      ref={page}
      className="question-page"
      aria-labelledby="question-title"
    >
      <header>
        <p className="question-meta">
          <QuestionSign
            look={waitsForYou ? "yours" : isSettled ? "answered" : "others"}
          />
          {isSettled ? (
            <>
              {!answer.by
                ? "Decided"
                : `${answer.by.name} ${answer.decision ? "decided" : "says"}`}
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
        <h2 id="question-title" ref={heading} tabIndex={-1}>
          {isSettled ? answer.title : title}
        </h2>
        {isSettled && <p className="question-meta">{title}</p>}
        {isSettled && answer.text !== answer.title && (
          <p className="question-text">{answer.text}</p>
        )}
        {!isSettled && detail.situation && (
          <p className="question-text">
            {detail.situation}
            {detail.situationCut && "…"}
          </p>
        )}
      </header>
      <div className="question-said">
        <p role="status">{said}</p>
        {isUndoAbove && undoing}
      </div>
      {!isAsked && isSettled && !open && why}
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
        <QuestionTurns detail={detail} onEarlier={onEarlier} />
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
      {stands !== "set-aside" && !detail.you && !isAsked && (
        <p className="question-meta">
          as {you} ·{" "}
          <button
            type="button"
            className="text-link"
            aria-label="Change who you are"
            disabled={isSaving}
            onClick={() => {
              save.unask();
              setWants(null);
              setRenaming(true);
            }}
          >
            Change
          </button>
        </p>
      )}
      {others.length > 0 && (
        <section>
          <h3>What else was offered</h3>
          <dl className="question-others">
            {others.map((one) => (
              <div key={one.id}>
                <dt>{one.title}</dt>
                {one.means && <dd>{one.means}</dd>}
              </div>
            ))}
          </dl>
        </section>
      )}
      <Records
        title={isSettled ? "What rests on it" : "It is about"}
        {...detail.rests}
        onOpen={onOpenRecord}
      />
      {files.length > 0 && (
        <p className="question-meta">In {[...new Set(files)].join("; ")}</p>
      )}
      {isSettled && (
        <details
          className="question-before"
          // What was said since the answer is not to be looked for.
          open={(talk.messages[0]?.at ?? "") > (answer.at ?? "")}
        >
          <summary>
            How it was settled:{" "}
            {counted(turnsTotal + talk.total, "message", "messages")}
          </summary>
          {detail.situation && (
            <p className="question-text">{detail.situation}</p>
          )}
          <QuestionTurns detail={detail} onEarlier={onEarlier} />
        </details>
      )}
    </article>
  );
}

function Records({
  title,
  total,
  records,
  onOpen,
}: {
  title: string;
  total: number;
  records: Resting[];
  onOpen: (record: string) => void;
}) {
  if (!total) return null;
  return (
    <section>
      <h3>{title}</h3>
      <ul className="question-records">
        {records.map(({ record, title: name, state }) => (
          <li key={record}>
            <button type="button" onClick={() => onOpen(record)}>
              <code>{record}</code>
              <span>{name}</span>
              <StateMark state={shownState(state)} />
            </button>
          </li>
        ))}
      </ul>
      {total > records.length && (
        <p className="question-meta">and {total - records.length} more</p>
      )}
    </section>
  );
}
