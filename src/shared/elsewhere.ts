// SPDX-License-Identifier: MIT
/** Where else a record looks built (architecture/other-worktrees.ts), and the
 * words of every place that says it. */
import { dayName } from "./said-time.js";

export interface Elsewhere {
  worktree: string;
  branch?: string;
  /** When its store last changed. */
  at: string;
}
/** What is said of each record for which there is something to say. */
export type Remarks = Record<
  string,
  { elsewhere?: Elsewhere[]; askedThere?: string[] }
>;
export const looksBuiltWords = (
  { worktree, branch, at }: Elsewhere,
  now: Date,
): string =>
  `looks built in worktree ${worktree} (${branch === undefined || branch === worktree ? "" : `branch ${branch}, `}${dayName(new Date(at), now)}): look there before you build it`;
/** Where there is room for a few words. */
export const looksBuiltBriefly = (some: readonly Elsewhere[]): string =>
  `looks built in worktree${some.length === 1 ? "" : "s"} ${some.map(({ worktree }) => worktree).join(" and ")}`;
/** `Q1@work`: "Q1 was asked about it in worktree work and waits". */
export function askedThereWords(question: string): string {
  const [id, worktree] = question.split("@") as [string, string];
  return `${id} was asked about it in worktree ${worktree} and waits`;
}
/** Of what can be started: "1 of them looks built in worktree work already". */
export const someLookBuilt = (
  { count, worktrees }: { count: number; worktrees: readonly string[] },
  /** There is only this one. */
  isOnly: boolean,
): string =>
  `${isOnly ? "It" : `${count.toLocaleString("en")} of them`} ${count === 1 ? "looks" : "look"} built in worktree${worktrees.length === 1 ? "" : "s"} ${worktrees.join(" and ")} already`;
export const unreadThere = (worktree: string) =>
  `Worktree ${worktree} cannot be read from here: what is built there is not known.`;
