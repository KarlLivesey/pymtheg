// SPDX-License-Identifier: MIT
/** What other worktrees have of a record (architecture/other-worktrees.ts), in
 * the words of every place that says it. */
import type { Elsewhere } from "../architecture/other-worktrees.js";
import { dayName } from "../shared/said-time.js";

const notKnown: Record<NonNullable<Elsewhere["why"]>, string> = {
  "not-read": "its code was not read there",
  "changed-since": "its code changed there since it was read",
  "design-is-newer": "its design there is newer than what was loaded",
  "other-words": "",
};
export function elsewhereWords(one: Elsewhere, now: Date): string {
  const { worktree, branch, state, why, at, isOld } = one,
    where = `in worktree ${worktree}${branch === undefined || branch === worktree ? "" : ` (branch ${branch})`}`,
    last = isOld ? `, last changed ${dayName(new Date(at), now)}` : "";
  if (state === "built")
    return isOld
      ? `also built ${where}${last}`
      : `built ${where}, not here yet`;
  return why === "other-words"
    ? `built ${where}, where the record says something else${last}`
    : `linked ${where}; whether it is built there is not known: ${notKnown[why!]}${last}`;
}
/** `Q1@work`, `Q2@work`: "Q1 and Q2, asked in worktree work". */
export function askedThere(questions: readonly string[]): string {
  const parts = questions.map((one) => one.split("@") as [string, string]),
    [, worktree] = parts[0]!;
  return parts.every(([, other]) => other === worktree)
    ? `${parts.map(([id]) => id).join(" and ")}, asked in worktree ${worktree}`
    : questions.join(" and ");
}
export const unreadThere = (worktree: string) =>
  `Worktree ${worktree} cannot be read from here: what is built there is not known.`;
