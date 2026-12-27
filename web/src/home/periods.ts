// SPDX-License-Identifier: MIT
// The times one can look back over, in one's own days: where each begins, the
// same time before it, and how it is said.
import { useEffect, useState } from "react";
import { moment } from "./moment";

export type PeriodId = "visit" | "today" | "week" | "month";
export interface Period {
  id: PeriodId;
  name: string;
  /** In a sentence: "since yesterday, 17:40". */
  said: string;
  /** What the same time before it is called; none where there is none. */
  before: string | undefined;
  /** From when to count, each up to the next: the time before first, if there
   * is one, then the days. */
  bounds: string[];
}

const midnight = (today: number, daysBefore: number) => {
  const date = new Date(today);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - daysBefore,
  );
};
/** With the visit itself no more than the server counts. */
const longest = 60;

/** The days of a visit: from the moment one was here, then by midnight. */
function sinceVisit(today: number, since: string): string[] {
  const days: string[] = [];
  for (let n = 0; n <= longest; n++) {
    const begins = midnight(today, n).toISOString();
    if (begins <= since) return [since, ...days.toReversed()];
    days.push(begins);
  }
  return [since];
}

export function periodsOf(today: number, since: string | null): Period[] {
  const days = (n: number, id: PeriodId, name: string): Period => ({
    id,
    name,
    said: n === 1 ? "today" : `in the last ${n} days`,
    before: n === 1 ? "yesterday" : `in the ${n} days before`,
    bounds: [
      midnight(today, 2 * n - 1).toISOString(),
      ...Array.from({ length: n }, (_, i) =>
        midnight(today, n - 1 - i).toISOString(),
      ),
    ],
  });
  return [
    ...(since === null
      ? []
      : [
          {
            id: "visit" as const,
            name: "Since you were here",
            said: `since ${moment(since)}`,
            before: undefined,
            bounds: sinceVisit(today, since),
          },
        ]),
    days(1, "today", "Today"),
    days(7, "week", "7 days"),
    days(30, "month", "30 days"),
  ];
}

/** The one an address names, else the first that says most: the time since one
 * was here, or the last days. */
export const periodOf = (periods: readonly Period[], id = "visit"): Period =>
  periods.find((one) => one.id === id) ??
  periods.find((one) => one.id === "week")!;

const startOfToday = () => midnight(Date.now(), 0).getTime();
/** When today began; another once it is tomorrow. */
export function useToday(): number {
  const [today, setToday] = useState(startOfToday);
  useEffect(() => {
    const timer = setInterval(() => setToday(startOfToday()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}
