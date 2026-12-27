// SPDX-License-Identifier: MIT
// What happened, in numbers and in words, from what was counted.
import type { Happened } from "../../../src/architecture/happened";
import type { PlanListVersion } from "../../../src/shared/plan-list";
import { dayName } from "./moment";
import type { Period } from "./periods";

export type Kind = "built" | "changes" | "answered";
export interface Count {
  kind: Kind;
  /** In the period, and in the time before it, where that is known. */
  now: number;
  before: number | undefined;
  days: number[];
  name: string;
  /** From when it is known at all, where that is within the time. */
  knownFrom: string | undefined;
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
    const days = period.before ? counts.slice(1) : counts,
      now = sum(days);
    return {
      kind,
      now,
      days,
      name: name(now),
      before: period.before && !knownFrom ? counts[0] : undefined,
      knownFrom,
    };
  };
  const { built, changes, answered } = found;
  return [
    ...("counts" in built
      ? [
          count("built", built.counts, (n) =>
            n === 1 ? "record built" : "records built",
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
  version: PlanListVersion | undefined,
  found: Happened | null,
  period: Period,
  waiting: number,
): string {
  const parts: string[] = [];
  if (version?.open && version.total > 0)
    parts.push(
      `${version.title || version.id} is ${version.done.toLocaleString("en")} of ${version.total.toLocaleString("en")} done`,
    );
  if (found) {
    const { built, changes } = found;
    const counts = countsOf(found, period),
      of = (kind: Kind) => counts.find((one) => one.kind === kind)?.now ?? 0;
    if (of("built"))
      parts.push(
        `${many(of("built"), "record was", "records were")} built ${period.said}`,
      );
    else if (of("changes") && "branch" in changes)
      parts.push(
        `${many(of("changes"), "change", "changes")} reached ${changes.branch} ${period.said}`,
      );
    else if (
      period.id === "visit" &&
      "counts" in built &&
      "counts" in changes &&
      !of("answered")
    )
      parts.push(`nothing happened ${period.said}`);
  }
  if (waiting)
    parts.push(`${many(waiting, "question waits", "questions wait")} for you`);
  if (!parts.length) return "";
  const last = parts.length > 1 ? parts.pop()! : undefined;
  const all = parts.join("; ") + (last ? `, and ${last}` : "");
  return `${all.charAt(0).toUpperCase()}${all.slice(1)}.`;
}
