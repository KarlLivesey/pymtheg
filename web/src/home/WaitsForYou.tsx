// SPDX-License-Identifier: MIT
// The questions that wait for whoever is here: the first is answered in place,
// the next is named below it. Nothing waits: nothing is shown.
import { useEffect, useRef, useState } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { writeAddress } from "../address";
import { QuestionDetail } from "../questions/QuestionDetail";
import type { QuestionsWaiting } from "../questions/useQuestionsWaiting";
import { follow } from "../Rail";
import { Button } from "../ui/Button";
import { NotRead } from "./NotRead";
import { useRead, type Read } from "./useRead";
import "../questions/questions.css";

const turnsShown = 20;

export interface OpenQuestion {
  id: string;
  detail: Read<QuestionPage>;
  /** Another one that waits, if this one is to make room for it. */
  next: (() => void) | undefined;
}
/** The first as it was read last. Other places read the list without it: who
 * comes back finds it there all the same, while it still waits. */
let before: QuestionPage | undefined;
/** The question that is answered on Home. The first comes with the list, and
 * stays, answered too, until the next is asked for: one that is more urgent
 * does not take its place while somebody reads or writes. */
export function useOpenQuestion(waiting: QuestionsWaiting): OpenQuestion {
  const { list, as, round } = waiting;
  const came = list.value?.first;
  useEffect(() => {
    if (came) before = came;
  }, [came]);
  const isStill = ({
      question,
      waitsForYou,
    }: {
      question: string;
      waitsForYou?: boolean;
    }) => !!waitsForYou && question === before?.question,
    first = came ?? (list.value?.items.some(isStill) ? before : undefined);
  const [open, setOpen] = useState<QuestionPage | null>(null);
  const isFirst = !open || first?.question === open.question;
  if (first && isFirst && first !== open) setOpen(first);
  const read = useRead<QuestionPage>(
    open && !isFirst
      ? `questions/one?question=${encodeURIComponent(open.question)}&limit=${turnsShown}${as}`
      : null,
    round,
    open?.question,
  );
  // Read by itself, it is newer than what came with the list.
  if (!isFirst && read.value && read.value !== open) setOpen(read.value);
  return {
    id: open?.question ?? "",
    detail: !isFirst && read.error ? read : { ...read, value: open, error: "" },
    next: first && !isFirst ? () => setOpen(first) : undefined,
  };
}

/** The plan's list, where what waits for an answer says whether it is theirs
 * to give. */
export function withAnswers(
  read: Read<PlanList>,
  { list }: QuestionsWaiting,
): Read<PlanList> {
  if (!read.value) return read;
  const yours = new Set(list.value?.yours?.map(({ question }) => question));
  const items = read.value.items.map((row) => {
    const { trouble } = row,
      on = trouble?.waitsForAnswer;
    if (!trouble || on === undefined) return row;
    const brief = `waits for ${yours.has(on) ? "your" : "an"} answer`;
    return { ...row, trouble: { ...trouble, brief } };
  });
  return { ...read, value: { ...read.value, items } };
}

export function WaitsForYou({
  waiting,
  open,
  onQuestion,
  onRecord,
}: {
  waiting: QuestionsWaiting;
  open: OpenQuestion;
  /** Opens it in the plan; none is all of them. */
  onQuestion: (question: string) => void;
  onRecord: (id: string) => void;
}) {
  const { list, count, readAgain } = waiting,
    { id, detail, next } = open;
  const part = useRef<HTMLElement>(null);
  const [then] = (list.value?.items ?? []).filter(
    (one) => one.waitsForYou && one.question !== id,
  );
  const isWaiting = !!detail.value?.waitsForYou;
  const more = count - (then ? 1 : 0) - (isWaiting ? 1 : 0);
  if (!list.error && !id && !then) return null;
  return (
    <section
      ref={part}
      className="home-waits"
      aria-label="Waits for you"
      tabIndex={-1}
    >
      {list.error && (
        <NotRead error={list.error} rows={0} onRetry={readAgain} />
      )}
      {id && (
        <div className="home-question">
          {detail.value ? (
            <QuestionDetail
              key={id}
              detail={detail.value}
              isBrief
              onChanged={readAgain}
              onEarlier={() => onQuestion(id)}
              onOpenRecord={onRecord}
            />
          ) : (
            <NotRead error={detail.error} rows={4} onRetry={readAgain} />
          )}
        </div>
      )}
      {!isWaiting && next && (
        <Button
          onClick={() => {
            next();
            part.current?.focus();
          }}
        >
          Next question
        </Button>
      )}
      {then && (
        <p className="home-then">
          {id ? "Then: " : "It waits for you: "}
          <a
            href={writeAddress({
              view: "plan",
              show: "questions",
              question: then.question,
            })}
            onClick={(event) => follow(event, () => onQuestion(then.question))}
          >
            {then.title}
          </a>
          {more > 0 && (
            <>
              {" and "}
              <button
                type="button"
                className="text-link"
                onClick={() => onQuestion("")}
              >
                {more.toLocaleString("en")} more
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
}
