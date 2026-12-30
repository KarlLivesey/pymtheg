// SPDX-License-Identifier: MIT
// How far a version of the plan is: the one count for every page, the command
// line and the report.
import type { EntryProgressState } from "../architecture/plan-versions.js";

export interface ProgressCounts {
  /** With what was dropped or carried on; `howFar` counts without. */
  total: number;
  planned: number;
  built: number;
  /** Settled by the design alone, with no code (an accepted decision). */
  accepted: number;
  unverified: number;
  dropped: number;
  carried: number;
  /** Optional entries switched off: shown, never in `total`. */
  disabled: number;
}
/** What a version counts a record as: done is built, or settled with no code;
 * gone is what is in it no longer, or was left out of it. */
export const countedAs: Record<EntryProgressState, "done" | "to-do" | "gone"> =
  {
    built: "done",
    accepted: "done",
    planned: "to-do",
    unverified: "to-do",
    dropped: "gone",
    carried: "gone",
    disabled: "gone",
  };
/** How many are in it still, and how many of them are done. */
export function howFar(progress: ProgressCounts) {
  const states = Object.entries(countedAs) as [
    EntryProgressState,
    (typeof countedAs)[EntryProgressState],
  ][];
  const count = (...as: string[]) =>
    states.reduce(
      (n, [state, one]) => n + (as.includes(one) ? progress[state] : 0),
      0,
    );
  return { total: count("done", "to-do"), done: count("done") };
}
