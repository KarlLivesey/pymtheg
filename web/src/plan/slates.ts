// SPDX-License-Identifier: MIT
// How the records of a version lie on its roof: what each looks like, and how
// they are laid in courses, each on its own where that can be told apart, else
// one slate for several.
import type {
  PlanCourse,
  SlateCount,
  SlateKind,
} from "../../../src/shared/plan-list";
import { howItStands, shownState } from "../ui/state";

/** In the order they stand in what explains them. */
export const looks = [
  "laid",
  "slipped",
  "half",
  "waits",
  "undecided",
  "open",
  "unplanned",
  "out",
] as const;
export type Look = (typeof looks)[number];
/** What each says of several records. */
export const legend: Record<Look, string> = {
  laid: shownState("built").word,
  slipped: "drifted",
  half: shownState("unverified").word,
  waits: "wait for you",
  undecided: shownState("undecided").word,
  open: shownState("planned").word,
  unplanned: shownState("unplanned").word,
  out: "left out or replaced",
};
/** Whether whoever looks is the one to answer it. */
export type IsYours = (question: string) => boolean;
/** Whether something said about a record waits for whoever looks. */
export type SaidWaits = (record: string) => boolean;

export function lookOf(slate: SlateKind, isYours: IsYours) {
  const { mark, word } = howItStands(slate, isYours);
  const look: Look =
    mark === "waits"
      ? "waits"
      : mark === "drifted"
        ? "slipped"
        : mark === "built" || mark === "accepted"
          ? "laid"
          : mark === "unchecked"
            ? "half"
            : mark === "proposed"
              ? "undecided"
              : mark === "dropped"
                ? "out"
                : slate.state === "unplanned"
                  ? "unplanned"
                  : "open";
  return {
    look,
    word:
      look === "open" && slate.waitsForAnswers
        ? `${word}, waits for an answer`
        : word,
  };
}

export type LookCounts = Record<Look, number>;
export function countLooks(
  counts: readonly SlateCount[],
  isYours: IsYours,
): LookCounts {
  const sums = Object.fromEntries(looks.map((look) => [look, 0])) as LookCounts;
  for (const one of counts) sums[lookOf(one, isYours).look] += one.count;
  return sums;
}

export interface Laying {
  /** Slates in a line of a course, at most. */
  perLine: number;
  /** Records that one slate stands for. */
  each: number;
}
/** Each slate wide enough to be pressed, over a few lines; where that would be
 * too many lines, narrow ones in a line for each course. */
export function layingOf(
  courses: readonly PlanCourse[],
  isPhone: boolean,
): Laying {
  const wide = isPhone ? 10 : 24,
    narrow = isPhone ? 40 : 120,
    lines = isPhone ? 16 : 10;
  if (courses.every(({ slates }) => slates)) {
    const needed = courses.reduce(
      (n, { total }) => n + Math.ceil(total / wide),
      0,
    );
    return { perLine: needed <= lines ? wide : narrow, each: 1 };
  }
  const most = Math.max(...courses.map(({ total }) => total));
  return { perLine: narrow, each: round(most / narrow) };
}
/** The next of 1, 2, 5, 10, 20, 50 … */
function round(n: number): number {
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  return ten * ([1, 2, 5, 10].find((step) => step * ten >= n) ?? 10);
}

/** What the slates of a course look like where one stands for several. What
 * one has to look at has a slate of its own, however few they are. */
export function severalOf(counts: LookCounts, each: number): Look[] {
  const several = looks.flatMap((look) => {
    const n = Math.round(counts[look] / each),
      isSeen = look !== "laid" && look !== "open";
    return Array<Look>(counts[look] && isSeen ? Math.max(1, n) : n).fill(look);
  });
  // A course is there, however little is in it beside the others.
  return several.length ? several : looks.filter((look) => counts[look]);
}
