// SPDX-License-Identifier: MIT
// Calls that may lead to a declaration without its being certain: how many,
// why, and where they are; and apart from them those that only share its name.
// Without any of either, nothing is said.
import { Fragment } from "react";
import type { PossibleCallers as Read } from "../../src/studio/code-graph-callers";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

const reasons = {
  "target-hint": "with a hint in the code to this one, which is not confirmed",
  "receiver-qualified": "by its name and type, which is not confirmed",
};

export function PossibleCallers({
  id,
  after,
}: {
  id: string;
  /** What is read of the declaration: its code is shown first, as one reader
   * answers both. */
  after: object;
}) {
  const { last, error, retry } = usePanelRead<Read | null>(
    "code-graph/possible-callers?id=" + encodeURIComponent(id),
    after,
  );
  if (error)
    return (
      <GraphReadError
        error={error}
        label="Retry uncertain calls"
        retry={retry}
      />
    );
  if (!last?.calls.length) return null;
  const { definite, may, named, name, atLeast, early, why, calls } = last;
  const certain = early
    ? "The first index has not finished, so no call was followed yet."
    : definite
      ? `${definite} ${definite === 1 ? "call leads" : "calls lead"} here for certain.`
      : "No call leads here for certain.";
  return (
    <section aria-label="Calls that may lead here">
      <p>
        {certain}
        {may > 0 && ` ${may}${atLeast ? " or more" : ""} may: `}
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
          {named.toLocaleString("en")}{" "}
          {atLeast
            ? "calls or more use"
            : `${definite || may ? "more " : ""}${named === 1 ? "call uses" : "calls use"}`}{" "}
          the name <code>{name}</code>; what{" "}
          {named === 1 ? "it calls" : "they call"} is not known.
        </p>
      )}
      <details>
        <summary>Show the calls</summary>
        <ul>
          {calls.map(({ name, file, line }, i) => (
            <li key={i}>
              {name}{" "}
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
