// SPDX-License-Identifier: MIT
// The questions of the plan: the list, and one of them beside it; where there
// is no room for both, one after the other. The open one is in the address.
import { useState } from "react";
import type {
  QuestionPage,
  QuestionsPage,
} from "../../../src/studio/questions-protocol";
import { NotRead } from "../home/NotRead";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Empty";
import { QuestionDetail } from "./QuestionDetail";
import { QuestionList } from "./QuestionList";
import { asYou, useYourName } from "./your-name";
import "./questions.css";

const pageSize = 20;

export function QuestionsView({
  selected,
  onSelect,
  round,
  onAgain,
  onAsk,
  onOpenRecord,
}: {
  /** The open question; none is the list. */
  selected: string;
  onSelect: (question: string) => void;
  /** Another number whenever the questions are to be read: the same as for the
   * number of those that wait, so that both say the same. */
  round: number;
  onAgain: () => void;
  onAsk: () => void;
  onOpenRecord: (record: string) => void;
}) {
  const [limit, setLimit] = useState(pageSize);
  const [turns, setTurns] = useState(pageSize);
  const as = asYou(useYourName());
  const list = useRead<QuestionsPage>(
    `questions?limit=${limit}${as}`,
    round,
    "questions",
  );
  const one = useRead<QuestionPage>(
    selected
      ? `questions/one?question=${encodeURIComponent(selected)}&limit=${turns}${as}`
      : null,
    round,
    selected,
  );
  const isEmpty = list.value?.items.length === 0;
  if (isEmpty && !selected)
    return (
      <Empty title="No questions yet">
        <p>
          When an agent has to know something only you can say, it asks here. An
          answer is kept in the plan, with what else was offered. You can ask
          too: an agent reads it when it works here.
        </p>
        <Button onClick={onAsk}>Ask</Button>
      </Empty>
    );
  return (
    <div className="questions" data-open={selected ? "" : undefined}>
      <div className="questions-list">
        {list.value ? (
          <QuestionList
            list={list.value}
            selected={selected}
            onSelect={onSelect}
            onMore={() => setLimit((n) => n + pageSize)}
          />
        ) : (
          <NotRead error={list.error} rows={6} onRetry={onAgain} />
        )}
      </div>
      <div className="questions-one">
        {selected ? (
          <>
            <button
              type="button"
              className="text-link questions-back"
              onClick={() => onSelect("")}
            >
              ‹ All questions
            </button>
            {one.value ? (
              <QuestionDetail
                key={selected}
                detail={one.value}
                onChanged={onAgain}
                onEarlier={() => setTurns((n) => n + pageSize)}
                onOpenRecord={onOpenRecord}
              />
            ) : (
              <NotRead error={one.error} rows={4} onRetry={onAgain} />
            )}
          </>
        ) : (
          <p className="question-meta">
            Choose a question to read or answer it.
          </p>
        )}
      </div>
    </div>
  );
}
