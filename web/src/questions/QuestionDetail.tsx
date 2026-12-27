// SPDX-License-Identifier: MIT
// One question: waiting, it is answered here; answered, the answer is the
// heading, and below it what else was offered and what became of it.
import { useEffect, useRef, useState } from "react";
import type { AnsweredQuestion } from "../../../src/architecture/questions-change";
import type { Resting } from "../../../src/architecture/questions-read";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { moment } from "../home/since-sentence";
import { Button } from "../ui/Button";
import { shownState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { AnswerField } from "./AnswerField";
import { useAnswerDraft } from "./answer-drafts";
import { QuestionSign } from "./QuestionSign";
import { QuestionTurns } from "./QuestionTurns";
import { forWhom, savedWords, whoAsks } from "./question-words";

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
    detail;
  const heading = useRef<HTMLHeadingElement>(null);
  const [wantsChange, setChanging] = useState(false);
  // Words that are not sent keep their field, whoever answers meanwhile.
  const isChanging = !!useAnswerDraft(question) || wantsChange;
  const [save, setSave] = useState<AnsweredQuestion>();
  const said = save && savedWords(save, detail);
  const isSettled = !!answer && !waitsFor;
  const isOwn = !!detail.you && asked.by?.name === detail.you;
  // What was answered is read from its heading on: the field is gone.
  useEffect(() => {
    if (save) heading.current?.focus();
  }, [save]);
  // Chosen far down in the list, it is in sight.
  useEffect(() => {
    heading.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const others =
    isSettled && !isChanging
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
    <article className="question-page" aria-labelledby="question-title">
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
              {whoAsks(asked.by?.name, detail.you, asked.for)}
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
      <p className="question-said" role="status">
        {said}
      </p>
      {!isSettled && detail.turnsTotal > 0 && (
        <QuestionTurns detail={detail} onEarlier={onEarlier} />
      )}
      {stands !== "set-aside" &&
        (isSettled && !isChanging ? (
          <Button className="question-change" onClick={() => setChanging(true)}>
            Change the answer
          </Button>
        ) : (
          <AnswerField
            key={question}
            detail={detail}
            onKeep={isSettled ? () => setChanging(false) : undefined}
            onWrite={() => setChanging(true)}
            onSaved={(saved) => {
              if (saved) {
                setSave(saved);
                setChanging(false);
              }
              onChanged();
            }}
          />
        ))}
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
        <details className="question-before">
          <summary>
            How it was settled:{" "}
            {counted(detail.turnsTotal, "answer", "answers")}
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
