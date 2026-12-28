// SPDX-License-Identifier: MIT
// What was said about a record, on its own page: what is open of it, each one
// press from its thread, and how much is resolved. Nothing where nothing was
// said.
import { useEffect, useRef, useState } from "react";
import type { SaidRow } from "../../../src/architecture/said-about";
import type { SaidPage } from "../../../src/studio/questions-protocol";
import { writeAddress } from "../address";
import { moment } from "../home/moment";
import { NotRead } from "../home/NotRead";
import { useRead } from "../home/useRead";
import { entryKey } from "../useAddress";
import { QuestionSign } from "./QuestionSign";
import { feedbackWords } from "./question-words";
import { asYou, useYourName } from "./your-name";
import "./said-about.css";

/** Open ones shown before somebody asks for all. */
const atFirst = 5,
  most = 500;

/** As it was when somebody went on to a thread: the browser's Back leads to
 * the same place. */
interface Left {
  entry: string;
  question: string;
  isAll: boolean;
  withResolved: boolean;
}
let left: Left | undefined;

export function SaidAbout({
  record,
  round,
}: {
  /** By its ID in the plan. */
  record: string;
  /** Another number whenever something may have been said. */
  round: string;
}) {
  const [back] = useState(() =>
    left?.entry === entryKey() ? left : undefined,
  );
  const [isAllNow, setAll] = useState<boolean>(),
    [withResolvedNow, setWithResolved] = useState<boolean>(),
    [again, setAgain] = useState(0);
  const as = asYou(useYourName());
  const { value, error } = useRead<SaidPage>(
    `questions/said?record=${encodeURIComponent(record)}&limit=${isAllNow || withResolvedNow || back ? most : atFirst}${withResolvedNow || back ? "&resolved=1" : ""}${as}`,
    `${round} ${again}`,
    record + as,
  );
  const items = value?.items ?? [],
    waiting = items.filter(({ waitsFor }) => waitsFor !== undefined),
    over = items.filter(({ waitsFor }) => waitsFor === undefined);
  // What one came from is shown, wherever it is by now.
  const isIt = ({ question }: SaidRow) => question === back?.question,
    isAll = isAllNow ?? (!!back?.isAll || waiting.findIndex(isIt) >= atFirst),
    withResolved = withResolvedNow ?? (!!back?.withResolved || over.some(isIt));
  const section = useRef<HTMLElement>(null),
    isRead = !!value;
  useEffect(() => {
    if (!isRead || !back || back !== left) return;
    left = undefined;
    section.current
      ?.querySelector<HTMLElement>(`[data-said="${CSS.escape(back.question)}"]`)
      ?.focus();
  }, [isRead, back]);
  if (error)
    return (
      <NotRead error={error} rows={1} onRetry={() => setAgain((n) => n + 1)} />
    );
  if (!value || !(value.open + value.resolved)) return null;
  const { open, resolved, readAs } = value;
  return (
    <section
      ref={section}
      className="said-about"
      aria-label="Said about it"
      onClick={({ target }) => {
        const question = (target as HTMLElement).dataset.said;
        if (question)
          left = { entry: entryKey(), question, isAll, withResolved };
      }}
    >
      <h3>Said about it</h3>
      <Rows rows={isAll ? waiting : waiting.slice(0, atFirst)} you={readAs} />
      {open > atFirst && (
        <button
          type="button"
          className="text-link"
          aria-expanded={isAll}
          onClick={() => setAll(!isAll)}
        >
          {isAll ? "Fewer" : `${open - atFirst} more`}
        </button>
      )}
      {resolved > 0 && (
        <button
          type="button"
          className="text-link"
          aria-expanded={withResolved}
          onClick={() => setWithResolved(!withResolved)}
        >
          {resolved} resolved
        </button>
      )}
      {withResolved && <Rows rows={over} you={readAs} />}
    </section>
  );
}

const Rows = ({
  rows,
  you,
}: {
  rows: readonly SaidRow[];
  you: string | null;
}) =>
  rows.length > 0 && (
    <ul>
      {rows.map((row) => (
        <li key={row.question}>
          <QuestionSign
            isFeedback
            look={
              row.waitsForYou
                ? "yours"
                : row.waitsFor === undefined
                  ? "answered"
                  : "others"
            }
          />
          <div>
            <a
              className="text-link"
              data-said={row.question}
              href={writeAddress({
                view: "plan",
                show: "questions",
                question: row.question,
              })}
            >
              {row.title}
            </a>
            <small data-yours={row.waitsForYou}>
              {feedbackWords(row, you)}
              {row.waitsForYou && " · waits for you"} ·{" "}
              {moment((row.last ?? row).at)}
            </small>
          </div>
        </li>
      ))}
    </ul>
  );
