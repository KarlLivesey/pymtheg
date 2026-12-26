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
  /** What is used: the last part of its name is marked in the line. */
  mark: string;
  /** How often the same one does. */
  times?: number;
}) {
  const word = mark.split(/[.:]+/).at(-1)!;
  // The use begins with the name, or with what the file calls it by.
  const named = word ? text.indexOf(word, from) : -1;
  const [used] = /^[\w$]*/.exec(text.slice(from))!;
  const at = named < 0 ? from : named;
  const end = at + (named < 0 ? used : word).length;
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
        {/* The end gives way first, then the beginning: never the name. */}
        <span className="use-before">
          <bdi>{text.slice(0, at)}</bdi>
        </span>
        {end > at && <mark>{text.slice(at, end)}</mark>}
        <span className="use-after">{text.slice(end)}</span>
      </code>
      {times > 1 && <small className="use-more">{times} times</small>}
    </>
  );
}
