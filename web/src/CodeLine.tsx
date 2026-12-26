// SPDX-License-Identifier: MIT
// One line of code in a list: whose it is, where, and the line itself with a
// name in it marked. What it lies in is a `use-line`: a button, or no more
// than a row.
import "./code-line.css";

export function CodeLine({
  name,
  doubt,
  how,
  line,
  text,
  from,
  to,
  times = 1,
}: {
  /** Whose line it is; not said again under the first of several. */
  name?: string | undefined;
  /** It is not certain: told by a ring and in words. */
  doubt?: "may" | "not known" | undefined;
  /** How it uses what is marked, where that is not plain. */
  how?: string | undefined;
  line: number;
  text: string;
  /** Where in it the name is that is marked. */
  from: number;
  to: number;
  /** How often the same one does. */
  times?: number;
}) {
  return (
    <>
      {name !== undefined && (
        <span className="use-name">
          {doubt && (
            <>
              <i className={`use-doubt ${doubt === "may" ? "may" : ""}`} />
              <span className="sr-only">{doubt}: </span>
            </>
          )}
          {name} {how && <small>{how}</small>}
        </span>
      )}
      <span className="use-at">
        <span className="sr-only">
          {name === undefined && doubt && `${doubt}: `}line{" "}
        </span>
        {line}
      </span>
      <code>
        {/* The end gives way first, then the beginning: never the name. */}
        <span className="use-before">
          <bdi>{text.slice(0, from)}</bdi>
        </span>
        {to > from && <mark>{text.slice(from, to)}</mark>}
        <span className="use-after">{text.slice(to)}</span>
      </code>
      {times > 1 && <small className="use-more">{times} times</small>}
    </>
  );
}
