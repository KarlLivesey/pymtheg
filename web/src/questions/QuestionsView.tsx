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
import { Empty } from "../ui/Empty";
import { QuestionDetail } from "./QuestionDetail";
import { QuestionList } from "./QuestionList";
import { yourName } from "./your-name";
import "./questions.css";

const pageSize = 20;

export function QuestionsView({
  selected,
  onSelect,
  changes,
  onOpenRecord,
}: {
  /** The open question; none is the list. */
  selected: string;
  onSelect: (question: string) => void;
  /** Another number whenever the plan changed. */
  changes: number;
  onOpenRecord: (record: string) => void;
}) {
  const [limit, setLimit] = useState(pageSize);
  const [turns, setTurns] = useState(pageSize);
  const [again, setAgain] = useState(0);
  /** As who whoever is here said something last, where Git has no name. */
  const [name, setName] = useState(yourName);
  const as = name ? `&by=${encodeURIComponent(name)}` : "";
  const round = changes + again;
  const retry = () => setAgain((n) => n + 1);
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
          answer is kept in the plan, with what else was offered.
        </p>
      </Empty>
    );
  return (
    <div className="questions" data-open={selected ? "" : undefined}>
      <div className="questions-list">
        {list.value ? (
          <QuestionList
            list={{ ...list.value, you: list.value.you ?? (name || null) }}
            selected={selected}
            onSelect={onSelect}
            onMore={() => setLimit((n) => n + pageSize)}
          />
        ) : (
          <NotRead error={list.error} rows={6} onRetry={retry} />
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
                onChanged={() => {
                  setName(yourName());
                  retry();
                }}
                onEarlier={() => setTurns((n) => n + pageSize)}
                onOpenRecord={onOpenRecord}
              />
            ) : (
              <NotRead error={one.error} rows={4} onRetry={retry} />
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
