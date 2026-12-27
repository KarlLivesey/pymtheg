// SPDX-License-Identifier: MIT
// The newest things that happened in the last days, each leading to what it
// is; the numbers are in what lies behind it, day by day.
import type { Happened } from "../../../src/architecture/happened";
import { writeAddress, type Address } from "../address";
import { follow } from "../Rail";
import { countsOf } from "./happened-words";
import { Unknown } from "./HappenedNumbers";
import { NotRead } from "./NotRead";
import type { Period } from "./periods";
import { HappenedLines } from "./HappenedLines";
import { daysAddress } from "./DayByDay";
import type { Read } from "./useRead";
import "./happened.css";

/** The newest are enough: the others are a press away. */
export const linesShown = 6;

export function WhatHappened({
  read: { value: found, error },
  period,
  you,
  onRecord,
  onQuestion,
  onDays,
  onHistory,
  onRetry,
}: {
  read: Read<Happened>;
  period: Period;
  /** Whose answers are "you". */
  you: string | null;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
  /** All that happened in that time. */
  onDays: (days: Address) => void;
  onHistory: () => void;
  onRetry: () => void;
}) {
  const days = daysAddress(period.id);
  return (
    <section
      className="home-happened"
      aria-labelledby="home-happened-title"
      tabIndex={-1}
    >
      <header>
        <h2 id="home-happened-title">Last 7 days</h2>
      </header>
      {found ? (
        <>
          <HappenedLines
            most={linesShown}
            found={found}
            period={period}
            counts={countsOf(found, period)}
            you={you}
            onRecord={onRecord}
            onQuestion={onQuestion}
          />
          <Unknown found={found} />
        </>
      ) : (
        <NotRead error={error} rows={8} onRetry={onRetry} />
      )}
      {(found || error) && (
        <p className="home-more">
          <a
            className="text-link"
            href={writeAddress(days)}
            onClick={(event) => follow(event, () => onDays(days))}
          >
            All, day by day
          </a>
          <button type="button" className="text-link" onClick={onHistory}>
            Who saved what in the plan
          </button>
        </p>
      )}
    </section>
  );
}
