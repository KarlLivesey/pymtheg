// SPDX-License-Identifier: MIT
/** One that somebody names, a question or feedback, read or written under by
 * the same call: for callers that show both in one list. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { writeToFeedback } from "./feedback-change.js";
import { readFeedback, type FeedbackDetail } from "./feedback-read.js";
import { bare } from "./plan-records-read.js";
import { PlanVersionError } from "./plan-versions.js";
import { feedbackName } from "./question-talk-files.js";
import { writeToQuestion } from "./questions-change.js";
import {
  reading,
  readQuestion,
  type QuestionDetail,
} from "./questions-read.js";

/** Whether it names feedback. A record of the plan can be called like that:
 * then it is the record that is meant. */
export const namesFeedback = async (
  input: CodeLinkOptions & { question: string },
) =>
  feedbackName.test(input.question.trim()) &&
  !(await reading(input, (now) =>
    now.plan.records.record(bare(input.question.trim())),
  ));

export const readOne = async (
  input: Parameters<typeof readQuestion>[0],
): Promise<({ kind: "question" } & QuestionDetail) | FeedbackDetail> =>
  (await namesFeedback(input))
    ? readFeedback(input)
    : { kind: "question", ...(await readQuestion(input)) };

export async function writeUnder(
  input: Parameters<typeof writeToQuestion>[0] &
    Pick<Parameters<typeof writeToFeedback>[0], "became">,
) {
  if (await namesFeedback(input)) return writeToFeedback(input);
  if (input.became !== undefined)
    throw new PlanVersionError(
      "invalid-input",
      `${input.question} is no feedback: what comes of a question is its answer. Nothing was written.`,
      [input.question],
    );
  return writeToQuestion(input);
}
