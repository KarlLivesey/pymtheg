// SPDX-License-Identifier: MIT
// Calls that may lead to a declaration without its being certain: how many,
// why, and where they are; and apart from them those that only share its name.
// Without any of either, nothing is said.
import { Fragment } from "react";
import type { PossibleCallers as Read } from "../../src/studio/code-graph-callers";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

const reasons = {
  "target-hint": "that name it as one of several",
  "receiver-qualified": "by its name and type, which is not confirmed",
};

export function PossibleCallers({
  id,
  codeChanges,
  onShow,
  listed = false,
}: {
  id: string;
  codeChanges: number;
  /** Shows a declaration in its file. */
  onShow: (path: string, id: string) => void;
  /** The certain ones are listed beside it, so they are not said again; that
   * there are no others is. */
  listed?: boolean;
}) {
  const { last, error, retry } = usePanelRead<Read | null>(
    "code-graph/possible-callers?id=" + encodeURIComponent(id),
    codeChanges,
  );
  if (error)
    return (
      <GraphReadError
        error={error}
        label="Retry uncertain calls"
        retry={retry}
      />
    );
  if (!last || (!listed && !last.calls.length)) return null;
  if (!last.calls.length && !last.early)
    return <p className="muted">No uncertain call names it.</p>;
  const { definite, may, named, name, atLeast, early, why, calls } = last;
  const more = atLeast ? " or more" : "";
  const certain = early
    ? "The first index has not finished, so no call was followed yet."
    : definite
      ? `${definite} ${definite === 1 ? "call leads" : "calls lead"} here for certain.`
      : "No call leads here for certain.";
  return (
    <section aria-label="Calls that may lead here">
      <p>
        {(!listed || early) && certain}
        {may > 0 && ` ${may}${more} may: `}
        {why.map(({ match, of, count }, i) => (
          <Fragment key={match + of}>
            {i > 0 && "; "}
            {why.length > 1 && `${count} `}
            {count === 1 ? "call " : "calls "}
            {match === "interface-method" ? (
              <>
                of <code>{of}</code>, which this answers
              </>
            ) : (
              reasons[match]
            )}
          </Fragment>
        ))}
        {may > 0 && "."}
      </p>
      {named > 0 && (
        <p className="muted">
          {named}
          {more} {definite || may ? "more " : ""}
          {named === 1 ? "call uses" : "calls use"} the name <code>{name}</code>
          ; what {named === 1 ? "it calls" : "they call"} is not known.
        </p>
      )}
      <details>
        <summary>Show the calls</summary>
        <ul>
          {calls.map(({ id, name, file, line }, i) => (
            <li key={i}>
              <button
                type="button"
                className="text-link"
                disabled={!id}
                onClick={() => id && onShow(file, id)}
              >
                {name}
              </button>{" "}
              <code>
                {file}:{line}
              </code>
            </li>
          ))}
        </ul>
        {may + named > calls.length && (
          <p className="muted">
            The first {calls.length}. <code>pymtheg graph callers</code> gives
            all.
          </p>
        )}
      </details>
    </section>
  );
}
