// SPDX-License-Identifier: MIT
// The questions that wait for whoever is here: the first is answered in place,
// the others lead to it in the plan. Nothing waits: nothing is shown.
import { useRef, useState } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { writeAddress } from "../address";
import { shownRecordId } from "../display";
import { QuestionDetail } from "../questions/QuestionDetail";
import { QuestionSign } from "../questions/QuestionSign";
import { rowWords } from "../questions/question-words";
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
/** The question that is answered on Home. The first comes with the list, and
 * stays, answered too, until the next is asked for: one that is more urgent
 * does not take its place while somebody reads or writes. */
export function useOpenQuestion(waiting: QuestionsWaiting): OpenQuestion {
  const { list, as, round } = waiting;
  const first = list.value?.first;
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
    detail: !isFirst && read.error ? read : { value: open, error: "" },
    next: first && !isFirst ? () => setOpen(first) : undefined,
  };
}

/** The plan's list without the questions that are asked above it; what waits
 * for one of them waits for an answer. */
export function withoutAsked(
  read: Read<PlanList>,
  { list }: QuestionsWaiting,
): Read<PlanList> {
  if (!read.value) return read;
  const asked = new Set(
    list.value?.items.flatMap((one) => (one.waitsForYou ? one.question : [])),
  );
  const items = read.value.items
    .filter(({ id }) => !asked.has(shownRecordId(id)))
    .map((row) =>
      row.trouble?.waitsOn && asked.has(row.trouble.waitsOn)
        ? {
            ...row,
            trouble: { ...row.trouble, brief: "waits for your answer" },
          }
        : row,
    );
  const total = read.value.total - (read.value.items.length - items.length);
  return { ...read, value: { ...read.value, items, total } };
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
  if (!list.error && !id) return null;
  const rows = (list.value?.items ?? []).filter(
    (one) => one.waitsForYou && one.question !== id,
  );
  const isWaiting = !!detail.value?.waitsForYou;
  const more = count - rows.length - (isWaiting ? 1 : 0);
  const you = list.value?.readAs ?? null;
  return (
    <section
      ref={part}
      className="home-waits"
      aria-labelledby="home-waits-title"
      tabIndex={-1}
    >
      <header>
        <h2 id="home-waits-title">Waits for you</h2>
        {count > 0 ? (
          <span className="home-number">
            {count === 1
              ? "1 question"
              : `${count.toLocaleString("en")} questions`}
          </span>
        ) : (
          list.value && <span className="home-quiet">nothing more</span>
        )}
      </header>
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
      {rows.length > 0 && (
        <ul>
          {rows.map((row) => (
            <li key={row.question}>
              <QuestionLink question={row.question} onOpen={onQuestion}>
                <QuestionSign look="yours" />
                <span>
                  <strong>{row.title}</strong>
                  <small>{rowWords(row, you)}</small>
                </span>
              </QuestionLink>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && (
        <button
          type="button"
          className="text-link"
          onClick={() => onQuestion("")}
        >
          {more.toLocaleString("en")} more
        </button>
      )}
    </section>
  );
}

const QuestionLink = ({
  question,
  onOpen,
  children,
}: {
  question: string;
  onOpen: (question: string) => void;
  children: React.ReactNode;
}) => (
  <a
    href={writeAddress({ view: "plan", show: "questions", question })}
    className="home-asked"
    onClick={(event) => follow(event, () => onOpen(question))}
  >
    {children}
  </a>
);
