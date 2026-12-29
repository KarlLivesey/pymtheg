// SPDX-License-Identifier: MIT
// All that happened in a time, day by day: the page behind Home's numbers. The
// time and what is listed are in its address.
import { useEffect, useRef, useState } from "react";
import type { Happened } from "../../../src/architecture/happened";
import { writeAddress, type Address } from "../address";
import { follow } from "../Rail";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { countsOf, kinds, type Kind } from "./happened-words";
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
  // What the address asks for stays what is asked for, also while it is not
  // read, and where it is not known.
  const only = kinds.find((kind) => kind === address.kind),
    known = counts.find(({ kind }) => kind === only);
  const charted = known ?? counts.find(({ now }) => now > 0) ?? counts[0];
  const inList = counts.filter(({ kind }) => !only || kind === only);
  const total = inList.reduce((n, { now }) => n + now, 0);
  // The button goes with the last lines: the focus goes on to the first of them.
  const lines = useRef<HTMLDivElement>(null),
    before = useRef<number>(undefined);
  useEffect(() => {
    const at = document.activeElement;
    if (before.current === undefined) return;
    if (at !== document.body && at !== lines.current) {
      before.current = undefined;
      return;
    }
    const next = lines.current?.querySelectorAll("li")[before.current];
    if (next) {
      next.tabIndex = -1;
      before.current = undefined;
    }
    (next ?? lines.current)?.focus({ preventScroll: true });
  }, [most, found]);
  return (
    <section className="day-by-day" aria-labelledby="day-by-day-title">
      <header>
        <a
          className="button way-back"
          href={writeAddress({ view: "home" })}
          onClick={(event) => follow(event, onHome)}
        >
          ← Home
        </a>
        <h2 id="day-by-day-title">What happened, day by day</h2>
        <Segmented
          label="In which time"
          options={periods.map(({ id, name }) => [id, name] as const)}
          value={period.id}
          onChange={(time) => onAddress(daysAddress(time, only))}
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
              pressed={only}
              period={told}
              onPress={(kind) =>
                onAddress(
                  daysAddress(period.id, kind === only ? undefined : kind),
                )
              }
            />
            {(!only || known) && (
              <>
                <Unknown found={found} />
                <Days count={charted} period={told} />
              </>
            )}
          </div>
          <div className="day-lines" ref={lines} tabIndex={-1}>
            {only && !known ? (
              <>
                <Unknown found={found} only={only} />
                <Button onClick={() => onAddress(daysAddress(period.id))}>
                  Show the others
                </Button>
              </>
            ) : (
              <HappenedLines
                found={found}
                period={told}
                counts={inList}
                most={most}
                you={you}
                onRecord={onRecord}
                onQuestion={onQuestion}
              />
            )}
            {total > most && most < longest && (
              <Button
                onClick={() => {
                  before.current = lines.current?.querySelectorAll("li").length;
                  setShown({ listed, most: Math.min(longest, most * 2) });
                }}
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
