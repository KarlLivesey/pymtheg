// SPDX-License-Identifier: MIT
// What is different in the documents of two versions of the plan.
import { useState } from "react";
import type {
  DocumentChange as Change,
  PlanCompared,
} from "../../../src/shared/plan-compared";
import { useRead, type Read } from "../home/useRead";
import { few } from "../../../src/shared/project-sentence";
import { ChangedLines } from "../plan/ChangedLines";

/** Compares a version of the plan with another one, by their documents alone,
 * or with the plan of today, again with every `round`. */
export function useDifference(
  current: string,
  by: { previous: string } | { round: number },
) {
  const [again, setAgain] = useState(0),
    isWithOther = "previous" in by;
  const read = useRead<PlanCompared>(
    `plan-changes/compared?${new URLSearchParams({
      current,
      ...(isWithOther ? { previous: by.previous, only: "documents" } : {}),
    }).toString()}`,
    isWithOther ? again : again + by.round,
  );
  return { ...read, retry: () => setAgain((n) => n + 1) };
}

/** While it is not there: that it comes, or why it does not. */
export const DifferenceWaits = ({
  error,
  retry,
}: Pick<Read<unknown>, "error"> & { retry: () => void }) =>
  error ? (
    <p role="alert">
      Not read: {error}{" "}
      <button type="button" className="text-link" onClick={retry}>
        Try again
      </button>
    </p>
  ) : (
    <p role="status">Reading…</p>
  );

/** So many stand there at once; the others are a press away. */
const shown = 3;

export function DocumentChanges({
  of: { count, first, removed },
  gone,
  saidOf = ({ startLine }) => `from line ${startLine}`,
}: {
  of: PlanCompared["documents"];
  /** What is said of a document that is not there any more. */
  gone: string;
  /** And beside the path of one that is. */
  saidOf?: (change: Change) => string;
}) {
  const all = count + removed.count,
    lines = [
      ...first.map((change) => (
        <DocumentChange
          key={change.path}
          change={change}
          said={saidOf(change)}
          isAlone={count === 1}
        />
      )),
      ...removed.first.map((path) => (
        <p key={path}>
          <span className="document-path">{path}</span> {gone}
        </p>
      )),
    ];
  return (
    <div className="document-changes">
      {lines.slice(0, shown)}
      {all > shown && (
        <details>
          <summary>
            and {few(all - shown, "more document", "more documents")}
          </summary>
          <div className="document-changes">
            {lines.slice(shown)}
            {all > lines.length && (
              <p>and {(all - lines.length).toLocaleString("en")} others</p>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

/** Its lines are worked out once they are looked at. */
function DocumentChange({
  change: { path, before, after, truncated },
  said,
  isAlone,
}: {
  change: Change;
  said: string;
  isAlone: boolean;
}) {
  const [isOpen, setOpen] = useState(isAlone);
  return (
    <details
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="document-path">{path}</span> <small>{said}</small>
      </summary>
      {isOpen && (
        <>
          <ChangedLines was={before} now={after} />
          {truncated && <small>Only the beginning is shown.</small>}
        </>
      )}
    </details>
  );
}
