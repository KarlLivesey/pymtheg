// SPDX-License-Identifier: MIT
// What happened in a time: the numbers that are known, one of them over its
// days, and the newest things themselves, each leading to what it is.
import { useState } from "react";
import type { Happened } from "../../../src/architecture/happened";
import { writeAddress, type Address } from "../address";
import { follow } from "../Rail";
import { Segmented } from "../ui/Segmented";
import { countsOf, type Kind } from "./happened-words";
import { Counts, Days, Unknown } from "./HappenedNumbers";
import { NotRead } from "./NotRead";
import type { Period, PeriodId } from "./periods";
import { HappenedLines } from "./HappenedLines";
import { daysAddress } from "./DayByDay";
import type { Read } from "./useRead";
import "./happened.css";

/** On Home the newest are enough: the others are a press away. */
const linesShown = 6;

export function WhatHappened({
  read,
  periods,
  period,
  told,
  onPeriod,
  you,
  onRecord,
  onQuestion,
  onDays,
  onHistory,
  onRetry,
}: {
  read: Read<Happened>;
  periods: readonly Period[];
  period: Period;
  /** The one that was read: another, for a moment, after a press. */
  told: Period;
  onPeriod: (period: PeriodId) => void;
  /** Whose answers are "you". */
  you: string | null;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
  /** All that happened in that time. */
  onDays: (days: Address) => void;
  onHistory: () => void;
  onRetry: () => void;
}) {
  const [chosen, setChosen] = useState<Kind>();
  const found = read.value,
    counts = found ? countsOf(found, told) : [];
  const shown =
    counts.find(({ kind }) => kind === chosen) ??
    counts.find(({ now }) => now > 0) ??
    counts[0];
  // A number that was pressed is what one wants to see more of.
  const days = daysAddress(told.id, chosen && shown?.kind);
  return (
    <section
      className="home-happened"
      aria-labelledby="home-happened-title"
      tabIndex={-1}
    >
      <header>
        <h2 id="home-happened-title">What happened</h2>
      </header>
      <Segmented
        label="In which time"
        options={periods.map(({ id, name }) => [id, name] as const)}
        value={period.id}
        onChange={onPeriod}
      />
      {!found || !shown ? (
        <NotRead error={read.error} rows={8} onRetry={onRetry} />
      ) : (
        <>
          <Counts
            label="Shown by the day"
            counts={counts}
            pressed={shown.kind}
            period={told}
            onPress={setChosen}
          />
          <Unknown found={found} />
          <Days count={shown} period={told} />
          <HappenedLines
            most={linesShown}
            found={found}
            period={told}
            counts={counts}
            you={you}
            onRecord={onRecord}
            onQuestion={onQuestion}
          />
          <a
            className="text-link"
            href={writeAddress(days)}
            onClick={(event) => follow(event, () => onDays(days))}
          >
            All, day by day
          </a>
        </>
      )}
      {(found || read.error) && (
        <button type="button" className="text-link" onClick={onHistory}>
          Who saved what in the plan
        </button>
      )}
    </section>
  );
}
