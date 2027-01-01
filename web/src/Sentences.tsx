// SPDX-License-Identifier: MIT
// What is said of how a design stands, each number in it leading to what it
// counts.
import { endOf, type Piece, type Sentence } from "../../src/reporting/standing";

export type Goals = Record<NonNullable<Piece["to"]>, () => void>;

export function Sentences({
  of,
  goals,
}: {
  of: readonly Sentence[];
  goals: Goals;
}) {
  return of.map((pieces, i) => (
    <span key={i}>
      {i > 0 && " "}
      {pieces.map(({ text, to, look = "" }, k) =>
        to ? (
          // A button is a box of its own: a sentence could not go on beside
          // the end of a long one.
          <span
            key={k}
            role="button"
            tabIndex={0}
            className={`text-link ${look}`}
            onClick={goals[to]}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              goals[to]();
            }}
          >
            {text}
          </span>
        ) : look ? (
          <strong key={k} className={look}>
            {text}
          </strong>
        ) : (
          text
        ),
      )}
      {endOf(pieces)}
    </span>
  ));
}
