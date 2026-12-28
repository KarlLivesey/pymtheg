// SPDX-License-Identifier: MIT
// Things that were said, each one press from its thread: who spoke last, whose
// turn it is and when.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SaidRow } from "../../../src/architecture/said-about";
import { writeAddress } from "../address";
import { moment } from "../home/moment";
import { entryKey } from "../useAddress";
import { QuestionSign } from "./QuestionSign";
import { feedbackWords } from "./question-words";
import "./said-about.css";

export const threadOf = (question: string) =>
  writeAddress({ view: "plan", show: "questions", question });

export const SaidRows = ({
  rows,
  you,
  where,
}: {
  rows: readonly SaidRow[];
  you: string | null;
  /** The place it is about, where there are several. */
  where?: (row: SaidRow) => ReactNode;
}) =>
  rows.length > 0 && (
    <ul className="said-rows">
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
              href={threadOf(row.question)}
            >
              {row.title}
            </a>
            <small data-yours={row.waitsForYou}>
              {where && <>{where(row)} · </>}
              {feedbackWords(row, you)}
              {row.waitsForYou && " · waits for you"} ·{" "}
              {moment((row.last ?? row).at)}
            </small>
          </div>
        </li>
      ))}
    </ul>
  );

/** A list as it was when somebody went on to a thread: the browser's Back
 * leads to the same line of it. */
interface Left {
  entry: string;
  list: string;
  question: string;
  isAll: boolean;
}
let left: Left | undefined;
/** Whether one is back from a thread of that list. */
export const backFrom = (list: string) =>
  left?.list === list && left.entry === entryKey() ? left : undefined;

/** Some of them, with the others one press away. */
export function SaidList({
  list,
  rows,
  atFirst = 5,
  ...shown
}: Parameters<typeof SaidRows>[0] & {
  /** Its name, to come back to. */
  list: string;
  atFirst?: number;
}) {
  const [back] = useState(() => backFrom(list)),
    [isAll, setAll] = useState(!!back?.isAll);
  const box = useRef<HTMLDivElement>(null),
    more = rows.length - atFirst;
  useEffect(() => {
    if (!back || back !== left) return;
    const link = box.current?.querySelector<HTMLElement>(
      `[data-said="${CSS.escape(back.question)}"]`,
    );
    if (!link) return;
    left = undefined;
    link.focus();
  }, [back, rows]);
  if (!rows.length) return null;
  return (
    <div
      ref={box}
      className="said-list"
      onClick={({ target }) => {
        const question = (target as HTMLElement).dataset.said;
        if (question) left = { entry: entryKey(), list, question, isAll };
      }}
    >
      <SaidRows rows={isAll ? rows : rows.slice(0, atFirst)} {...shown} />
      {more > 0 && (
        <button
          type="button"
          className="text-link"
          aria-expanded={isAll}
          onClick={() => setAll(!isAll)}
        >
          {isAll ? "Fewer" : `${more} more`}
        </button>
      )}
    </div>
  );
}
