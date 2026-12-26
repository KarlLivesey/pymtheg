// SPDX-License-Identifier: MIT
// Many questions at once: those that have one answer without a loss are put
// together first, so that a person is asked only what is theirs to decide.
import type { DesignQuestion } from "../../../src/shared/design-questions";
import { subjectOf } from "./Question";
import { changedWhere } from "./version-fields";

/** What "both" keeps whole: nobody loses a word. */
export type Lossless = "text" | "twins";
export const losslessOf = (question: DesignQuestion): Lossless | null =>
  question.of === "twins"
    ? "twins"
    : question.of === "text" && question.both !== null
      ? "text"
      : null;

/** R2 before R10. */
const byNumber = new Intl.Collator("en", { numeric: true });
/** Below this many of a kind they are as quickly asked one by one. */
const fewest = 4;
export interface Group {
  of: Lossless;
  questions: readonly DesignQuestion[];
}
export const groupsOf = (questions: readonly DesignQuestion[]): Group[] =>
  (["text", "twins"] as const).flatMap((of) => {
    const group = questions
      .filter((one) => losslessOf(one) === of)
      .sort((a, b) => byNumber.compare(a.path, b.path));
    return group.length >= fewest ? [{ of, questions: group }] : [];
  });

const amount = (n: number) => n.toLocaleString("en");
export const groupWords = ({ of, questions }: Group) =>
  of === "text"
    ? `${amount(questions.length)} records where each side changed something else`
    : `${amount(questions.length)} pairs of new records with the same ID`;

export function Sorting({
  groups,
  total,
  taken,
  onTake,
}: {
  groups: readonly Group[];
  total: number;
  taken: ReadonlySet<Lossless>;
  onTake: (of: Lossless, isTaken: boolean) => void;
}) {
  const left =
    total -
    groups.reduce(
      (sum, { of, questions }) => sum + (taken.has(of) ? questions.length : 0),
      0,
    );
  return (
    <>
      <p>
        {amount(total)} records were changed here and in the files. These can be
        kept together, with nothing left out:
      </p>
      {groups.map((group) => (
        <fieldset key={group.of} className="version-group">
          <legend>{groupWords(group)}</legend>
          <label>
            <input
              type="checkbox"
              checked={taken.has(group.of)}
              onChange={(event) => onTake(group.of, event.target.checked)}
            />
            <span>
              {group.of === "text"
                ? "Keep both changes in all of them"
                : "Keep both of every pair; the one that moves gets the next free ID"}
            </span>
          </label>
          <details>
            <summary>
              <span className="text-link">Look at the list</span>
            </summary>
            <ul>
              {group.questions.map((question) => (
                <li key={question.path}>
                  <span>{subjectOf(question)}</span>
                  <small>
                    {question.of === "twins"
                      ? `becomes ${question.to}`
                      : question.of === "text" && changedWhere(question)}
                  </small>
                </li>
              ))}
            </ul>
          </details>
        </fieldset>
      ))}
      <p>
        {left
          ? `Then ${left === 1 ? "one is" : `${amount(left)} are`} asked one by one.`
          : "Then nothing is left to ask."}
      </p>
    </>
  );
}
