// SPDX-License-Identifier: MIT
// What is wrong with the open record, each thing in a full sentence. The
// row in the list says only the worst of it.
import { useEffect, useState } from "react";
import type { WorkIssue } from "../../../src/architecture/work";
import { AnalysisList } from "../AnalysisList";
import { api } from "../api";

export interface IssuesRead {
  /** Undefined until they are read. */
  issues: WorkIssue[] | undefined;
  error: string;
  retry: () => void;
}
/** What the checks say about one record. Of the same record the last answer
 * stays until the newer one is there. */
export function useRecordIssues(
  id: string,
  revision: string,
  changes: number,
): IssuesRead {
  const key = `${revision} ${id} ${changes}`;
  const [read, setRead] = useState<{
    id: string;
    issues?: WorkIssue[];
    error?: string;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    api(
      "architecture/record-issues?" +
        new URLSearchParams({ revision, id }).toString(),
      undefined,
      request.signal,
    )
      .then((value) => {
        if (!request.signal.aborted)
          setRead({ id, issues: value as WorkIssue[] });
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted)
          setRead({
            id,
            error: reason instanceof Error ? reason.message : String(reason),
          });
      });
    return () => request.abort();
  }, [key, revision, id, attempt]);
  const shown = read?.id === id ? read : undefined;
  return {
    issues: shown?.issues,
    error: shown?.error ?? "",
    retry: () => setAttempt((n) => n + 1),
  };
}

export function RecordIssues({
  read: { issues, error, retry },
  loud = true,
  onOpenCopy,
}: {
  read: IssuesRead;
  /** It is what to do next; else it is told quietly. */
  loud?: boolean;
  /** Opens the other of two copies that differ. */
  onOpenCopy: (record: string) => void;
}) {
  if (error)
    return (
      <p role="alert">
        What is wrong here could not be read. {error}{" "}
        <button
          type="button"
          className="text-link"
          onClick={retry}
        >
          Try again
        </button>
      </p>
    );
  if (!issues?.length) return null;
  return (
    <section className={loud ? "record-issues" : "record-issues quiet"}
      aria-label="What needs attention">
      <h3>What needs attention</h3>
      <ul>
        {issues.map((issue, i) => (
          <li key={i}>
            {issue.message}
            {issue.origin === "imported" &&
              " It comes from an imported record: that may be notation Pymtheg does not read, not a fault in your plan."}
            {issue.missingRevisions && (
              <details>
                <summary>
                  Missing revisions ({issue.missingRevisions.length})
                </summary>
                <AnalysisList
                  label="Missing revisions"
                  rows={issue.missingRevisions}
                >
                  {(revision) => (
                    <div key={revision}>
                      <code>{revision}</code>
                    </div>
                  )}
                </AnalysisList>
              </details>
            )}
            {issue.kind === "diverged-target" && issue.target && (
              <>
                {" "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => onOpenCopy(issue.target!)}
                >
                  Open tracked copy
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
