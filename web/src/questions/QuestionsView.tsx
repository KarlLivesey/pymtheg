// SPDX-License-Identifier: MIT
// The questions of the plan: the list, and one of them beside it; where there
// is no room for both, one after the other. The open one is in the address.
import { useContext, useState } from "react";
import type {
  FeedbackPage,
  QuestionPage,
  TalkPage,
} from "../../../src/studio/questions-protocol";
import { NotRead } from "../home/NotRead";
import { useUnreadHere } from "../plan-unread";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Empty";
import { FeedbackDetail } from "./FeedbackDetail";
import { QuestionDetail } from "./QuestionDetail";
import { QuestionList } from "./QuestionList";
import { asYou, useYourName } from "./your-name";
import "./questions.css";
import { Slot } from "../Slots";
import { StudioAway, WhileUnread } from "../StudioAway";
import { usePhone } from "../useCompactArchitecture";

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
  const list = useRead<TalkPage>(
    `questions?feedback=1&limit=${limit}${as}`,
    round,
    "questions",
  );
  const one = useRead<({ kind: "question" } & QuestionPage) | FeedbackPage>(
    selected
      ? `questions/one?question=${encodeURIComponent(selected)}&limit=${turns}${as}`
      : null,
    round,
    selected,
  );
  const unread = useUnreadHere(!list.value && !!list.error);
  const isAway = !!useContext(StudioAway);
  const phone = usePhone();
  const isEmpty = list.value?.items.length === 0;
  if (isEmpty && !selected)
    return (
      <Empty title="Nothing said yet">
        <p>What you notice, and what your agent asks you, stands here.</p>
        <Button onClick={onAsk}>Say something</Button>
      </Empty>
    );
  if (isAway && !list.value && !one.value) return <WhileUnread />;
  const waits = list.value?.waitsForYou;
  return (
    <div className="questions" data-open={selected ? "" : undefined}>
      {phone && !selected && (
        <Slot name="views">
          <p className="tools-said">
            {waits === undefined
              ? ""
              : waits
                ? `${waits} ${waits === 1 ? "waits" : "wait"} for you`
                : "Nothing waits for you"}
          </p>
        </Slot>
      )}
      <div className="questions-list">
        {list.value ? (
          <QuestionList
            list={list.value}
            selected={selected}
            isSaidAbove={phone}
            onSelect={onSelect}
            onMore={() => setLimit((n) => n + pageSize)}
          />
        ) : (
          <NotRead
            error={list.error}
            rows={6}
            onRetry={() => {
              onAgain();
              unread?.again();
            }}
          />
        )}
      </div>
      <div className="questions-one">
        {selected ? (
          <>
            <button
              type="button"
              className="button way-back questions-back"
              onClick={() => onSelect("")}
            >
              ← All talk
            </button>
            {one.value?.kind === "feedback" ? (
              <FeedbackDetail
                key={selected}
                detail={one.value}
                onChanged={onAgain}
                onEarlier={() => setTurns((n) => n + pageSize)}
                onOpenRecord={onOpenRecord}
                onGone={() => {
                  onSelect("");
                  onAgain();
                }}
              />
            ) : one.value ? (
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
            Choose one to read it, or to say something to it.
          </p>
        )}
      </div>
    </div>
  );
}
