// SPDX-License-Identifier: MIT
// What is different in the documents of two versions of the plan.
import { useState } from "react";
import type { differenceSchema } from "../../../src/architecture/schema";
import { useRead, type Read } from "../home/useRead";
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

export function DocumentChanges({
  of: { documentChanges = [], removedDocuments },
  gone,
}: {
  of: Difference;
  /** What is said of a document that is not there any more. */
  gone: string;
}) {
  return (
    <div className="document-changes">
      {documentChanges.map(({ path, startLine, before, after, truncated }) => (
        <section key={path}>
          <h4>
            {path} <small>from line {startLine}</small>
          </h4>
          <ChangedLines was={before} now={after} />
          {truncated && <small>Only the beginning is shown.</small>}
        </section>
      ))}
      {removedDocuments.map((path) => (
        <p key={path}>
          {path} {gone}
        </p>
      ))}
    </div>
  );
}
