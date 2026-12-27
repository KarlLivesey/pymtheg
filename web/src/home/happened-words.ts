// SPDX-License-Identifier: MIT
// What happened, in numbers and in words, from what was counted.
import type { Happened } from "../../../src/architecture/happened";
import type { PlanList } from "../../../src/shared/plan-list";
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

const many = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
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

/** All of it in one sentence. What is said to have happened is the same number
 * that stands in the column, of the same time. */
export function sentenceOf(
  /** None while the plan is not read, or cannot be. */
  list: PlanList | null,
  found: Happened | null,
  period: Period,
  /** What waits for whoever is here. */
  waiting: { questions: number; feedback: number; isShort: boolean },
): string {
  const version = list?.version;
  const parts: string[] = [];
  if (version?.open && version.total > 0)
    parts.push(
      `${version.title || version.id} is ${version.done.toLocaleString("en")} of ${version.total.toLocaleString("en")} done`,
    );
  if (found) {
    const { changes } = found;
    const counts = countsOf(found, period),
      of = (kind: Kind) => counts.find((one) => one.kind === kind);
    const built = of("built"),
      reached = of("changes");
    if (built?.now)
      parts.push(
        `${many(built.now, "record got its", "records got their")} code ${period.said}`,
      );
    else if (reached?.now && "branch" in changes)
      parts.push(
        `${reached.isPart ? "at least " : ""}${many(reached.now, "change", "changes")} reached ${changes.branch} ${period.said}`,
      );
  }
  const { questions, feedback, isShort } = waiting;
  if (questions && feedback)
    parts.push(
      isShort
        ? `${questions + feedback} things wait for you`
        : `${many(questions, "question", "questions")} and ${many(feedback, "piece", "pieces")} of feedback wait for you`,
    );
  else if (questions)
    parts.push(
      `${many(questions, "question waits", "questions wait")} for you`,
    );
  else if (feedback)
    parts.push(
      `${many(feedback, "piece of feedback waits", "pieces of feedback wait")} for you`,
    );
  if (!parts.length)
    return version?.open
      ? `${version.title || version.id} has no records yet.`
      : list
        ? "No version is open."
        : "";
  const last = parts.length > 1 ? parts.pop()! : undefined;
  const all = parts.join("; ") + (last ? `, and ${last}` : "");
  return `${all.charAt(0).toUpperCase()}${all.slice(1)}.`;
}
