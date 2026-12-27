// SPDX-License-Identifier: MIT
// What happened, in numbers and in words, from what was counted.
import type { Happened } from "../../../src/architecture/happened";
import { dayName } from "./moment";
import type { Period } from "./periods";

export const kinds = ["built", "changes", "answered"] as const;
export type Kind = (typeof kinds)[number];
export interface Count {
  kind: Kind;
  /** In the period, and in the time before it, where that is known. */
  now: number;
  before: number | undefined;
  /** Each day's; none where it is not known. */
  days: (number | undefined)[];
  name: string;
  /** From when it is known at all, where that is within the time. */
  knownFrom: string | undefined;
  /** Within the period: there can be more than is counted. */
  isPart: boolean;
}

const sum = (counts: readonly number[]) => counts.reduce((a, b) => a + b, 0);

/** What is known of each; what is not known is not among them. */
export function countsOf(found: Happened, period: Period): Count[] {
  const count = (
    kind: Kind,
    counts: number[],
    name: (n: number) => string,
    knownFrom?: string,
  ): Count => {
    const from = period.before ? 1 : 0,
      now = sum(counts.slice(from));
    const days = counts.slice(from).map((n, i) => {
      const ends = period.bounds[from + i + 1];
      return knownFrom && ends && ends <= knownFrom ? undefined : n;
    });
    return {
      kind,
      now,
      days,
      name: name(now),
      before: period.before && !knownFrom ? counts[0] : undefined,
      knownFrom,
      isPart: !!knownFrom && knownFrom > period.bounds[from]!,
    };
  };
  const { built, changes, answered } = found;
  return [
    ...("counts" in built
      ? [
          count("built", built.counts, (n) =>
            n === 1 ? "record got its code" : "records got their code",
          ),
        ]
      : []),
    ...("counts" in changes
      ? [
          count(
            "changes",
            changes.counts,
            (n) => `${n === 1 ? "change" : "changes"} to ${changes.branch}`,
            changes.knownFrom,
          ),
        ]
      : []),
    count("answered", answered.counts, (n) =>
      n === 1 ? "question answered" : "questions answered",
    ),
  ];
}

export const beforeWords = (
  { before, knownFrom }: Count,
  period: Period,
): string =>
  knownFrom
    ? `known since ${dayName(new Date(knownFrom), new Date())}`
    : before === undefined
      ? ""
      : `${before.toLocaleString("en")} ${period.before}`;
