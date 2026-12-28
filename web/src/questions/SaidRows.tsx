// SPDX-License-Identifier: MIT
// Things that were said, each one press from its thread: who spoke last, whose
// turn it is and when.
import type { ReactNode } from "react";
import type { SaidRow } from "../../../src/architecture/said-about";
import { writeAddress } from "../address";
import { moment } from "../home/moment";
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
