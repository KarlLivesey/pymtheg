// SPDX-License-Identifier: MIT
// What somebody answered to a question about a decision or a risk that is still
// open, said the same wherever that is asked for: on the record, beside the
// question, and in what needs attention. It decides nothing by itself.

export interface AnsweredAbout {
  /** What was asked: "No" alone says nothing, and a question can be about two
   * records. None where that stands above already. */
  question?: string;
  by: string;
  isAgents: boolean;
  /** The agent that wrote it down, where one did that for a person. */
  passedOnBy?: string;
  /** Told, and not decided. */
  isTold: boolean;
  words: string;
}
/** "Asked “How far does the bicycle go?”, Sam decided: Three kilometres." What
 * an agent answered is for a person to say yes to: "… Claude answered: Three
 * kilometres. Is that so?" One that an agent passed on says so, as the talk
 * does: "… Sam decided (told Claude): Three kilometres." */
export function answeredWords(
  { question, by, isAgents, passedOnBy, isTold, words }: AnsweredAbout,
  you?: string | null,
): string {
  const who = by === you ? (question ? "you" : "You") : by,
    does = isAgents
      ? "answered"
      : isTold
        ? by === you
          ? "said"
          : "says"
        : "decided",
    end = /[.?!…]$/.test(words) ? "" : ".";
  return `${question ? `Asked “${question}”, ` : ""}${who} ${does}${passedOnBy ? ` (told ${passedOnBy})` : ""}: ${words}${end}${isAgents ? " Is that so?" : ""}`;
}
