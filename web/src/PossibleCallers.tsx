// SPDX-License-Identifier: MIT
// Calls that may lead to a declaration without its being certain: how many,
// why, and where they are. Without any, nothing is said.
import { Fragment } from "react";
import type { PossibleCallers as Read } from "../../src/studio/code-graph-callers";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

const reasons = {
  "target-hint": "that name it as one of several",
  "receiver-qualified": "by its name and type, which is not confirmed",
  "name-only": "of something with its name, nothing more is known",
};

export function PossibleCallers({
  id,
  codeChanges,
  onShow,
}: {
  id: string;
  codeChanges: number;
  /** Shows a declaration in its file. */
  onShow: (path: string, id: string) => void;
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
  if (!last?.unresolved) return null;
  const { definite, unresolved, atLeast, early, why, calls } = last;
  const certain = early
    ? "The first index has not finished, so no call was followed yet."
    : definite
      ? `${definite} ${definite === 1 ? "call leads" : "calls lead"} here for certain.`
      : "No call leads here for certain.";
  return (
    <section aria-label="Calls that may lead here">
      <p>
        {certain} {unresolved}
        {atLeast && " or more"} may:{" "}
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
        .
      </p>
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
        {unresolved > calls.length && (
          <p className="muted">
            The first {calls.length}. <code>pymtheg graph callers</code> gives
            all.
          </p>
        )}
      </details>
    </section>
  );
}
