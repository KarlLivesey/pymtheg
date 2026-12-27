// SPDX-License-Identifier: MIT
// All that happened in a time, day by day: the page behind Home's numbers. The
// time and what is listed are in its address.
import { useState } from "react";
import type { Happened } from "../../../src/architecture/happened";
import { writeAddress, type Address } from "../address";
import { follow } from "../Rail";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { countsOf, type Kind } from "./happened-words";
import { HappenedLines } from "./HappenedLines";
import { Counts, Days, Unknown } from "./HappenedNumbers";
import { NotRead } from "./NotRead";
import { periodOf, periodsOf, useToday, type PeriodId } from "./periods";
import { useRead } from "./useRead";
import "./happened.css";

export const daysAddress = (time: PeriodId, kind?: Kind): Address => ({
  view: "home",
  show: "days",
  time,
  ...(kind ? { kind } : {}),
});

const pageSize = 50;
/** No more are read at once. */
const longest = 1000;

export function DayByDay({
  address,
  since,
  round,
  you,
  onAddress,
  onHome,
  onRecord,
  onQuestion,
}: {
  address: Address;
  /** When somebody was here before; null where nobody was. */
  since: string | null;
  round: number;
  you: string | null;
  onAddress: (address: Address) => void;
  onHome: () => void;
  onRecord: (id: string) => void;
  onQuestion: (id: string) => void;
}) {
  const [again, setAgain] = useState(0);
  const periods = periodsOf(useToday(), since),
    period = periodOf(periods, address.time);
  const listed = `${period.id} ${address.kind ?? ""}`;
  const [shown, setShown] = useState({ listed, most: pageSize });
  const most = shown.listed === listed ? shown.most : pageSize;
  const read = useRead<Happened>(
    `happened?lines=${most}&bounds=${period.bounds.join()}`,
    round + again,
    "happened",
  );
  const found = read.value,
    told = periods.find(({ bounds }) => bounds[0] === found?.since) ?? period;
  const counts = found ? countsOf(found, told) : [];
  const only = counts.find(({ kind }) => kind === address.kind),
    charted = only ?? counts.find(({ now }) => now > 0) ?? counts[0];
  const inList = only ? [only] : counts;
  const total = inList.reduce((n, { now }) => n + now, 0);
  return (
    <section className="day-by-day" aria-labelledby="day-by-day-title">
      <header>
        <a
          className="text-link"
          href={writeAddress({ view: "home" })}
          onClick={(event) => follow(event, onHome)}
        >
          ‹ Home
        </a>
        <h2 id="day-by-day-title">What happened, day by day</h2>
        <Segmented
          label="In which time"
          options={periods.map(({ id, name }) => [id, name] as const)}
          value={period.id}
          onChange={(time) => onAddress(daysAddress(time, only?.kind))}
        />
      </header>
      {!found || !charted ? (
        <NotRead
          error={read.error}
          rows={12}
          onRetry={() => setAgain((n) => n + 1)}
        />
      ) : (
        <>
          <div className="day-numbers">
            <Counts
              label="Only these; press again for all"
              counts={counts}
              pressed={only?.kind}
              period={told}
              onPress={(kind) =>
                onAddress(
                  daysAddress(
                    period.id,
                    kind === only?.kind ? undefined : kind,
                  ),
                )
              }
            />
            <Unknown found={found} />
            <Days count={charted} period={told} />
          </div>
          <div className="day-lines">
            <HappenedLines
              found={found}
              period={told}
              counts={inList}
              most={most}
              you={you}
              onRecord={onRecord}
              onQuestion={onQuestion}
            />
            {total > most && most < longest && (
              <Button
                onClick={() =>
                  setShown({ listed, most: Math.min(longest, most * 2) })
                }
              >
                Show older
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
