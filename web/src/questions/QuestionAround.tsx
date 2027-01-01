// SPDX-License-Identifier: MIT
// What is around a question: what else was offered, the records and files it
// is about, and, once it is settled, how that came.
import type { Resting } from "../../../src/architecture/questions-read";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { shownItemState, waitsForYou } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { Choices } from "./Choices";
import { QuestionTurns } from "./QuestionTurns";

export function QuestionAround({
  detail,
  isSettled,
  isChanging,
  onEarlier,
  onOpenRecord,
}: {
  detail: QuestionPage;
  isSettled: boolean;
  /** The choices stand in the field: they are not listed again. */
  isChanging: boolean;
  onEarlier: () => void;
  onOpenRecord: (record: string) => void;
}) {
  const { asked, answer, turnsTotal, talk } = detail;
  const others =
    isSettled && !isChanging
      ? (detail.offer?.choices ?? []).filter((one) => one.id !== answer?.choice)
      : [];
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
    <>
      {others.length > 0 && (
        <Choices title="What else was offered" choices={others} />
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
          open={(talk.messages[0]?.at ?? "") > (answer?.at ?? "")}
        >
          <summary>
            How it was settled:{" "}
            {counted(turnsTotal + talk.total, "message", "messages")}
          </summary>
          {detail.situation && (
            <p className="question-text">{detail.situation}</p>
          )}
          <QuestionTurns
            question={detail.question}
            detail={detail}
            onEarlier={onEarlier}
            you={detail.readAs}
          />
        </details>
      )}
    </>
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
        {records.map(
          ({ record, kind, title: name, state, waitsForYou: waits }) => (
            <li key={record}>
              <button type="button" onClick={() => onOpen(record)}>
                <code>{record}</code>
                <span>{name}</span>
                {/* As the list calls it. */}
                <StateMark
                  state={waits ? waitsForYou : shownItemState(state, kind)}
                />
              </button>
            </li>
          ),
        )}
      </ul>
      {total > records.length && (
        <p className="question-meta">and {total - records.length} more</p>
      )}
    </section>
  );
}
