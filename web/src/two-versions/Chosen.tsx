// SPDX-License-Identifier: MIT
// What was chosen, seen as a whole before it is kept.
import type {
  DesignAnswer,
  DesignAnswers,
  DesignQuestion,
} from "../../../src/shared/design-questions";
import { answerWords, subjectOf } from "./Question";
import { groupWords, type Group } from "./Sorting";

/** Whether what an answer leaves out may have a reason, a group or a note,
 * which the history does not have. */
function isKeptAside(question: DesignQuestion, answer: DesignAnswer): boolean {
  switch (question.of) {
    case "versions":
    case "link":
    case "whole":
      return true;
    case "deleted":
      return answer === question.by;
    case "text":
      return answer !== "both" && question.path.startsWith("versions/");
    default:
      return false;
  }
}

export function Chosen({
  questions,
  groups,
  answers,
  onChange,
  onSort,
}: {
  /** Those asked one by one. */
  questions: readonly DesignQuestion[];
  /** Those answered together. */
  groups: readonly Group[];
  answers: DesignAnswers;
  onChange: (at: number) => void;
  onSort: () => void;
}) {
  const row = (
    key: string,
    subject: string,
    chosen: string,
    onPress: () => void,
  ) => (
    <li key={key}>
      <span>{subject}</span>
      <strong>{chosen}</strong>
      <button
        type="button"
        className="text-link"
        aria-label={`Change ${subject}`}
        onClick={onPress}
      >
        Change
      </button>
    </li>
  );
  return (
    <>
      <ul className="two-versions-chosen">
        {groups.map((group) =>
          row(
            group.of,
            groupWords(group),
            group.of === "text" ? "Both changes" : "Both records",
            onSort,
          ),
        )}
        {questions.map((question, i) =>
          row(
            question.path,
            subjectOf(question),
            answerWords(question, answers[question.path]!),
            () => onChange(i),
          ),
        )}
      </ul>
      <p>What you did not choose stays in the history.</p>
      {questions.some((one) => isKeptAside(one, answers[one.path]!)) && (
        <p>
          Reasons, groups and notes of code links that are left out are kept
          beside it: <code>pymtheg plan keep left-out</code>.
        </p>
      )}
    </>
  );
}
