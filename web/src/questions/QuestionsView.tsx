// SPDX-License-Identifier: MIT
// The questions of the plan: the list, and one of them beside it; where there
// is no room for both, one after the other. The open one is in the address.
import { useContext, useLayoutEffect, useRef, useState } from "react";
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
import { useShownFirst } from "./useShownFirst";
import { OnSend } from "./useQuestionSave";
import { asYou, useYourName } from "./your-name";
import "./questions.css";
import { Slot } from "../Slots";
import { StudioAway, WhileUnread } from "../StudioAway";
import { isFocusFree } from "../free-focus";
import { usePhone, useTalkInTurns } from "../useCompactArchitecture";

const pageSize = 20;

export function QuestionsView({
  selected,
  onSelect,
  onBegun,
  onLeave,
  round,
  onAgain,
  onAsk,
  onOpenRecord,
}: {
  /** The chosen question; none is the list, with one beside it where there is
   * room. */
  selected: string;
  onSelect: (question: string) => void;
  /** The one beside the list is written in: it is the chosen one, and going
   * there was no step. */
  onBegun: (question: string) => void;
  /** It was taken back: who is at another one by now stays there. */
  onLeave: (question: string) => void;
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
  const inTurns = useTalkInTurns();
  // Where it takes the place of the list, the focus goes with it.
  const back = useRef<HTMLButtonElement>(null),
    rows = useRef<HTMLDivElement>(null),
    last = useRef("");
  useLayoutEffect(() => {
    const to = selected
      ? back.current
      : last.current &&
        rows.current?.querySelector<HTMLElement>(
          `[data-question="${CSS.escape(last.current)}"]`,
        );
    last.current = selected;
    if (to && inTurns && isFocusFree(to)) to.focus();
  }, [selected, inTurns]);
  const first = useShownFirst(list.value, !!selected || inTurns, onBegun),
    shown = selected || first.question;
  const one = useRead<({ kind: "question" } & QuestionPage) | FeedbackPage>(
    shown
      ? `questions/one?question=${encodeURIComponent(shown)}&limit=${turns}${as}`
      : null,
    round,
    shown,
  );
  const unread = useUnreadHere(!list.value && !!list.error);
  const isAway = !!useContext(StudioAway);
  const phone = usePhone();
  const isEmpty = list.value?.items.length === 0;
  if (isEmpty && !selected)
    return (
      <Empty title="Nothing said yet">
        <p>What you notice, and what your agent asks you, stands here.</p>
        {/* Elsewhere the row of tools has it. */}
        {phone && <Button onClick={onAsk}>Say something</Button>}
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
      <div ref={rows} className="questions-list">
        {list.value ? (
          <QuestionList
            list={list.value}
            selected={shown}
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
        {shown && (
          <OnSend value={selected ? null : () => onBegun(shown)}>
            <button
              ref={back}
              type="button"
              className="button way-back questions-back"
              onClick={() => onSelect("")}
            >
              ← All talk
            </button>
            {one.value?.kind === "feedback" ? (
              <FeedbackDetail
                key={shown}
                detail={one.value}
                isChosen={!!selected}
                onChanged={onAgain}
                onEarlier={() => setTurns((n) => n + pageSize)}
                onOpenRecord={onOpenRecord}
                onGone={() => {
                  first.leave(shown);
                  onLeave(shown);
                  onAgain();
                }}
              />
            ) : one.value ? (
              <QuestionDetail
                key={shown}
                detail={one.value}
                onChanged={onAgain}
                onEarlier={() => setTurns((n) => n + pageSize)}
                onOpenRecord={onOpenRecord}
              />
            ) : (
              // Nobody asked for the first one: that it is read is not said.
              (selected || one.error) && (
                <NotRead error={one.error} rows={4} onRetry={onAgain} />
              )
            )}
          </OnSend>
        )}
      </div>
    </div>
  );
}
