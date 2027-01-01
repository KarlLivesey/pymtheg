// SPDX-License-Identifier: MIT
import type { AnswerAbout } from "../architecture/answers-about.js";

/** "Sam answered “How far?”: Three kilometres (Q2). A person has to accept D5." */
export const answeredWords = (
  record: string,
  answers: readonly AnswerAbout[],
): string =>
  [
    ...answers.map(({ question, title, answer, by }) => {
      const who = by
        ? `${by.name}${by.passedOnBy ? `, as ${by.passedOnBy} passed on,` : ""} answered`
        : "The plan answers";
      return `${who} “${title}”: ${answer} (${question}).`;
    }),
    `A person has to accept ${record}.`,
  ].join(" ");
