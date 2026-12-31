// SPDX-License-Identifier: MIT
// The design was changed here and in its files, and part of it in both: a
// person is asked one question after the other, and sees what they chose
// before anything is kept.
import { useLayoutEffect, useRef, useState } from "react";
import type {
  DesignAnswer,
  DesignAnswers,
  DesignSide,
  DesignWaiting,
} from "../../../src/shared/design-questions";
import { api } from "../api";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Chosen } from "./Chosen";
import { Question } from "./Question";
import { Sorting, groupsOf, losslessOf, type Lossless } from "./Sorting";
import "./two-versions.css";
import { useStaysOpen } from "../ui/useStaysOpen";

export function TwoVersions({
  waiting,
  onClose,
  onAnswered,
}: {
  waiting: DesignWaiting;
  onClose: () => void;
  /** Kept, or something else waits by now. */
  onAnswered: () => void;
}) {
  const [first] = useState(waiting.seen);
  return (
    <Questions
      // Others are answered anew.
      key={waiting.seen}
      waiting={waiting}
      isAgain={waiting.seen !== first}
      onClose={onClose}
      onAnswered={onAnswered}
    />
  );
}

/** Before the first question: the ones that go together are sorted out. */
const sorting = -1;

function Questions({
  waiting: { questions: all, seen, saved },
  isAgain,
  onClose,
  onAnswered,
}: {
  waiting: DesignWaiting;
  isAgain: boolean;
  onClose: () => void;
  onAnswered: () => void;
}) {
  const groups = groupsOf(all),
    start = groups.length ? sorting : 0;
  const [answers, setAnswers] = useState<DesignAnswers>({});
  const [taken, setTaken] = useState<ReadonlySet<Lossless>>(new Set());
  const [at, setAt] = useState(start);
  const [busy, setBusy] = useState(false);
  /** The answer has arrived: what is left is only to be read. */
  const [isKept, setIsKept] = useState(false);
  const { close, waits } = useStaysOpen(busy && !isKept, onClose);
  const [error, setError] = useState(
    isAgain
      ? "Something changed meanwhile, or an answer led to another question. This is what is asked now."
      : "",
  );
  const isTaken = (question: (typeof all)[number]) => {
    const of = losslessOf(question);
    return of !== null && taken.has(of);
  };
  const questions = all.filter((question) => !isTaken(question));
  // With several, what was chosen is seen as a whole before it is kept.
  const single = all.length === 1,
    question = questions[at],
    answer = question && answers[question.path];
  const top = useRef<HTMLParagraphElement>(null);
  const isMoved = useRef(false);
  useLayoutEffect(() => {
    if (!isMoved.current) return;
    top.current?.focus();
    top.current?.closest(".modal-body")?.scrollTo({ top: 0 });
  }, [at]);
  const go = (to: number) => {
    isMoved.current = true;
    setError("");
    setAt(to);
  };
  const choose = (path: string, chosen: DesignAnswer) =>
    setAnswers((old) => ({ ...old, [path]: chosen }));
  /** The rest as this one: for a pull that changed the same in many. */
  const sameForAll = (side: DesignSide) => {
    setAnswers((old) => ({
      ...old,
      ...Object.fromEntries(
        questions.slice(at).map(({ path }) => [path, side]),
      ),
    }));
    go(questions.length);
  };
  async function keep() {
    setBusy(true);
    setError("");
    try {
      await api("design-keep", {
        seen,
        answers: Object.fromEntries(
          all.map((one) => [
            one.path,
            isTaken(one) ? "both" : answers[one.path],
          ]),
        ),
      });
      setIsKept(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
    // It closes when nothing waits any more, and shows what still does.
    onAnswered();
  }
  const left = questions.length - at - 1;
  const isLast = at >= questions.length;
  return (
    <Dialog
      wide
      title="Changed here and in the files"
      onClose={onClose}
      closeLabel="Decide later"
      actions={
        <>
          {at > start ? (
            <Button onClick={() => go(at - 1)}>Back</Button>
          ) : (
            <Button reason={waits} onClick={close}>
              Decide later
            </Button>
          )}
          {!isLast && !single ? (
            <Button
              look="primary"
              reason={at === sorting || answer ? undefined : "Choose one first"}
              onClick={() => go(at + 1)}
            >
              Next
            </Button>
          ) : (
            <Button
              look="primary"
              reason={
                busy
                  ? "Keeping…"
                  : single && !answer
                    ? "Choose one first"
                    : undefined
              }
              onClick={() => void keep()}
            >
              Keep {single ? "this" : "these"}
            </Button>
          )}
        </>
      }
    >
      <div className="two-versions">
        {error && <p role="alert">{error}</p>}
        <p className="two-versions-step" ref={top} tabIndex={-1}>
          {at === sorting
            ? "First, what goes together"
            : isLast
              ? "What you chose"
              : single
                ? "One question"
                : `Question ${(at + 1).toLocaleString("en")} of ${questions.length.toLocaleString("en")}`}
        </p>
        {at === sorting ? (
          <Sorting
            groups={groups}
            total={all.length}
            taken={taken}
            onTake={(of, isOn) =>
              setTaken((old) => {
                const next = new Set(old);
                if (isOn) next.add(of);
                else next.delete(of);
                return next;
              })
            }
          />
        ) : question ? (
          <>
            <Question
              key={question.path}
              question={question}
              saved={saved[question.path]}
              answer={answer}
              onAnswer={(chosen) => choose(question.path, chosen)}
            />
            {left > 0 && (answer === "saved" || answer === "files") && (
              <button
                type="button"
                className="text-link"
                onClick={() => sameForAll(answer)}
              >
                Take what is{" "}
                {answer === "saved" ? "saved here" : "in the files"} for the{" "}
                {left === 1 ? "last one" : `other ${left.toLocaleString("en")}`}{" "}
                too
              </button>
            )}
          </>
        ) : (
          <Chosen
            questions={questions}
            groups={groups.filter(({ of }) => taken.has(of))}
            answers={answers}
            onChange={go}
            onSort={() => go(sorting)}
          />
        )}
      </div>
    </Dialog>
  );
}
