// SPDX-License-Identifier: MIT
// What is different in the documents of two versions of the plan.
import { useState } from "react";
import type { differenceSchema } from "../../../src/architecture/schema";
import { useRead, type Read } from "../home/useRead";
import { few } from "../../../src/shared/project-sentence";
import { ChangedLines } from "../plan/ChangedLines";

export type Difference = import("zod").infer<typeof differenceSchema>;

/** Compares a version of the plan with another one; none until both are known. */
export function useDifference(current: string, previous: string) {
  const [again, setAgain] = useState(0);
  const read = useRead<Difference>(
    current && previous
      ? `architecture/compare?${new URLSearchParams({ current, previous }).toString()}`
      : null,
    again,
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
  of: { documentChanges = [], removedDocuments },
  gone,
}: {
  of: Difference;
  /** What is said of a document that is not there any more. */
  gone: string;
}) {
  const lines = [
    ...documentChanges.map((change) => (
      <DocumentChange
        key={change.path}
        change={change}
        isAlone={documentChanges.length === 1}
      />
    )),
    ...removedDocuments.map((path) => (
      <p key={path}>
        <span className="document-path">{path}</span> {gone}
      </p>
    )),
  ];
  return (
    <div className="document-changes">
      {lines.slice(0, shown)}
      {lines.length > shown && (
        <details>
          <summary>
            and {few(lines.length - shown, "more document", "more documents")}
          </summary>
          <div className="document-changes">{lines.slice(shown)}</div>
        </details>
      )}
    </div>
  );
}

/** Its lines are worked out once they are looked at. */
function DocumentChange({
  change: { path, startLine, before, after, truncated },
  isAlone,
}: {
  change: NonNullable<Difference["documentChanges"]>[number];
  isAlone: boolean;
}) {
  const [isOpen, setOpen] = useState(isAlone);
  return (
    <details
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="document-path">{path}</span>{" "}
        <small>from line {startLine}</small>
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
