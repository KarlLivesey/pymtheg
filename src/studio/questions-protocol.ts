// SPDX-License-Identifier: MIT
/** The plan's questions as Studio's page gets them. */
import type { AnsweredQuestion } from "../architecture/questions-change.js";
import type {
  QuestionDetail,
  QuestionList,
} from "../architecture/questions-read.js";

/** Who the page speaks for: Git's name in a trusted project, else none. */
interface ForYou {
  you: string | null;
}
export type QuestionsPage = QuestionList & ForYou;
export type QuestionPage = QuestionDetail & ForYou;

/** What became of an answer. Refused, nothing was saved: something is built
 * on the one before, or somebody else answered meanwhile. */
export type AnswerResult =
  | { saved: AnsweredQuestion }
  | { refused: "answer-is-built" | "conflict"; message: string };
