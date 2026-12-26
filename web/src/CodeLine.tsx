// SPDX-License-Identifier: MIT
// One line of code in a list: whose it is, where, and the line itself with a
// name in it marked. What it lies in is a `use-line`: a button, or no more
// than a row.
import "./code-line.css";

export function CodeLine({
  name,
  how,
  line,
  text,
  from,
  mark,
  times = 1,
}: {
  /** Whose line it is; not said again under the first of several. */
  name?: string | undefined;
  /** How it uses what is marked, where that is not plain. */
  how?: string | undefined;
  line: number;
  text: string;
  /** Where in it the use begins: the name is marked from there on. */
  from: number;
  /** Marked where it stands in the line: the last part of it. */
  mark: string;
  /** How often the same one does. */
  times?: number;
}) {
  const word = mark.split(/[.:]+/).at(-1)!;
  const at = word ? text.indexOf(word, from) : -1;
  return (
    <>
      {name !== undefined && (
        <span className="use-name">
          {name} {how && <small>{how}</small>}
        </span>
      )}
      <span className="use-at">
        <span className="sr-only">line </span>
        {line}
      </span>
      <code>
        {at < 0 ? (
          text
        ) : (
          <>
            {text.slice(0, at)}
            <mark>{word}</mark>
            {text.slice(at + word.length)}
          </>
        )}
      </code>
      {times > 1 && <small className="use-more">{times} times</small>}
    </>
  );
}
