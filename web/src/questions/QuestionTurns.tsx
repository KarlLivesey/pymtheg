// SPDX-License-Identifier: MIT
// What was said to a question, the oldest first. The choices that count stand
// by the field; here an offer has its words, and one that was replaced names
// what it offered.
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { moment } from "../home/since-sentence";

export function QuestionTurns({
  detail,
  onEarlier,
}: {
  detail: QuestionPage;
  onEarlier: () => void;
}) {
  const { turns, turnsTotal, asked, offer } = detail;
  const choices = [asked, ...turns].flatMap((one) => one.choices ?? []);
  const titleOf = (id: string) =>
    choices.find((one) => one.id === id)?.title ?? id;
  const isCurrent = (first: string | undefined) =>
    !!first && offer?.choices[0]?.id === first;
  return (
    <section className="question-turns" aria-label="What was said">
      {turnsTotal > turns.length && (
        <button type="button" className="text-link" onClick={onEarlier}>
          {turnsTotal - turns.length} earlier
        </button>
      )}
      <ol>
        {turns.toReversed().map((turn) => (
          <li key={turn.turn} className={turn.by.is}>
            <p className="question-meta">
              <strong>{turn.by.name}</strong>
              {turn.by.passedOnBy && ` (told ${turn.by.passedOnBy})`} ·{" "}
              <time dateTime={turn.at}>{moment(turn.at)}</time>
            </p>
            {turn.choice !== undefined && (
              <p>
                chose <strong>{titleOf(turn.choice)}</strong>
              </p>
            )}
            {turn.agrees !== undefined && <p>agreed</p>}
            {turn.words && <p className="question-text">{turn.words}</p>}
            {turn.choices && !isCurrent(turn.choices[0]?.id) && (
              <p className="question-meta">
                offered {turn.choices.map(({ title }) => title).join(" · ")}
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
