// SPDX-License-Identifier: MIT
// Things that were said, each one press from its thread: who spoke last, whose
// turn it is and when.
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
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
 * leads to the same line of it, wherever that is by then. */
interface Left {
  entry: string;
  list: string;
  question: string;
  isAll: boolean;
}
let left: Left | undefined;
/** Where one is back from, on a page that is opened by going back to it. */
export const useBackFrom = () =>
  useState(() => (left?.entry === entryKey() ? left : undefined))[0];

export interface SaidListActions {
  /** Shows the titles of these threads, with the focus on the first. */
  goTo: (questions: readonly string[]) => void;
}
/** Some of them, with the others one press away. */
export function SaidList({
  list,
  goesOn,
  rows,
  atFirst = 5,
  actions,
  ...shown
}: Parameters<typeof SaidRows>[0] & {
  /** Its name, to come back to. */
  list: string;
  /** The list whose threads can have come here meanwhile. */
  goesOn?: string;
  atFirst?: number;
  actions?: Ref<SaidListActions> | undefined;
}) {
  const from = useBackFrom(),
    back = from && [list, goesOn].includes(from.list) ? from : undefined;
  const [isAllNow, setAll] = useState<boolean>(),
    at = rows.findIndex(({ question }) => question === back?.question),
    isAll = isAllNow ?? ((back?.list === list && back.isAll) || at >= atFirst);
  const box = useRef<HTMLDivElement>(null),
    more = rows.length - atFirst;
  const focusOn = (question: string) =>
    box.current
      ?.querySelector<HTMLElement>(`[data-said="${CSS.escape(question)}"]`)
      ?.focus();
  useEffect(() => {
    if (at < 0 || !back || back !== left) return;
    left = undefined;
    focusOn(back.question);
  }, [back, at]);
  useImperativeHandle(actions, () => ({
    goTo(questions) {
      if (rows.slice(atFirst).some((row) => questions.includes(row.question)))
        flushSync(() => setAll(true));
      focusOn(questions[0]!);
    },
  }));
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
