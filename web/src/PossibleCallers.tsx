// SPDX-License-Identifier: MIT
// On a declaration's page: that calls may lead to it without its being
// certain, how many and why. The list of its users has them one by one.
import { Fragment } from "react";
import type { MayUse } from "../../src/graph/may-use";
import { GraphReadError } from "./GraphReadError";
import { calls, SameName, Why } from "./may-words";
import { usePanelRead } from "./usePanelRead";

export function PossibleCallers({
  id,
  after,
  isBelowUses = false,
  onShow,
}: {
  id: string;
  /** What is read of the declaration: its code is shown first, as one reader
   * answers both. */
  after: object;
  /** Those that are certain stand above. */
  isBelowUses?: boolean;
  /** Opens the list of its users. */
  onShow: () => void;
}) {
  const { last, error, retry } = usePanelRead<MayUse | null>(
    `code-graph/may-use?id=${encodeURIComponent(id)}`,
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
  if (!last || (!last.reasons.length && !last.named.calls)) return null;
  const { definite, reasons, named, atLeast, early } = last;
  const may = reasons.reduce((n, reason) => n + reason.calls, 0);
  return (
    <section aria-label="Calls that may lead here">
      <p>
        {early
          ? "The first index has not finished, so no call was followed yet."
          : isBelowUses
            ? ""
            : definite
              ? `${definite} ${calls(definite)} ${definite === 1 ? "leads" : "lead"} here for certain.`
              : "No call leads here for certain."}
        {may > 0 && ` ${may}${atLeast ? " or more" : ""} may: `}
        {reasons.map((reason, i) => (
          <Fragment key={reason.match + reason.of}>
            {i > 0 && "; "}
            {reasons.length > 1 && `${reason.calls} `}
            <Why {...reason} />
          </Fragment>
        ))}
        {may > 0 && "."}
      </p>
      {named.calls > 0 && (
        <p className="muted">
          <SameName may={last} isMore={!!definite || !!may} />
        </p>
      )}
      <button type="button" className="text-link" onClick={onShow}>
        Show the calls
      </button>
    </section>
  );
}
