// SPDX-License-Identifier: MIT
// Which of two versions stays: what somebody said, and what that comes to.
import type { Choice, Conflict } from "./useBringing";

/** What was said of a document, as it was meant: of it alone, or of all. */
export interface Said {
  choice: Choice;
  ofAll?: true;
}

/** What it comes to with what is offered for the document. Where that is not
 * among it, an answer for all leaves the one here, and one for it alone is
 * open again. */
export function answerFor(
  { choices }: Conflict,
  said: Said | undefined,
): Choice | undefined {
  if (!said || choices.includes(said.choice)) return said?.choice;
  return said.ofAll && "keep-local";
}

/** The answer that was given for all of them, while it is that of each. */
export function saidOfAll(
  conflicts: readonly Conflict[],
  said: Readonly<Record<string, Said>>,
): Choice | undefined {
  const first = said[conflicts[0]?.path ?? ""];
  return first?.ofAll &&
    conflicts.every(({ path }) => {
      const one = said[path];
      return one?.ofAll && one.choice === first.choice;
    })
    ? first.choice
    : undefined;
}
