// SPDX-License-Identifier: MIT
// How the records of a version lie on its roof: what each looks like, and how
// they are laid in courses, each on its own where that can be told apart, else
// one slate for several.
import type { CSSProperties } from "react";
import type {
  PlanCourse,
  SlateCount,
  SlateKind,
} from "../../../src/shared/plan-list";
import { drifted, shownItemState, waitsForYou } from "../ui/state";

/** In the order they stand in what explains them. */
export const looks = ["laid", "slipped", "half", "waits", "open"] as const;
export type Look = (typeof looks)[number];
/** What each says of several records. */
export const legend: Record<Look, string> = {
  laid: "done",
  slipped: "drifted",
  half: "not checked",
  waits: "wait for you",
  open: "to build",
};
/** Whether whoever looks is the one to answer it. */
export type IsYours = (question: string) => boolean;
/** Whether something said about a record waits for whoever looks. */
export type SaidWaits = (record: string) => boolean;

export function lookOf(slate: SlateKind, isYours: IsYours) {
  const { state, kind, drift, waitsForAnswers } = slate;
  if (waitsForAnswers?.some(isYours))
    return { look: "waits" as const, word: waitsForYou.word };
  const own = shownItemState(state, kind),
    { mark, word } = drift ? drifted(own) : own;
  const look: Look =
    mark === "drifted"
      ? "slipped"
      : mark === "built" || mark === "accepted"
        ? "laid"
        : mark === "unchecked"
          ? "half"
          : "open";
  return {
    look,
    word:
      look === "slipped"
        ? "drifted"
        : look === "open" && waitsForAnswers
          ? "waits for an answer"
          : word,
  };
}

export type LookCounts = Record<Look, number>;
export function countLooks(
  counts: readonly SlateCount[],
  isYours: IsYours,
): LookCounts {
  const sums: LookCounts = { laid: 0, slipped: 0, half: 0, waits: 0, open: 0 };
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
/** How many records a slate stands for where each row has one line. */
export const eachInOneLine = (most: number, isPhone: boolean) =>
  round(most / (isPhone ? 60 : 120));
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

/** The same for a record every time: as slates come, no two quite alike. */
export function toneOf(id: string): CSSProperties {
  let n = 0x811c9dc5;
  for (let i = 0; i < id.length; i++)
    n = Math.imul(n ^ id.charCodeAt(i), 0x01000193);
  // IDs in a row differ in their last letter: every bit has to count.
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) >>> 0;
  const tone = (n >>> 28) % 4;
  return {
    "--tone": tone ? `var(--slate-${tone + 1})` : "var(--slate)",
  } as CSSProperties;
}
