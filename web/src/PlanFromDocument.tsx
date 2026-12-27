// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import type { DocumentRecords } from "../../src/architecture/plan-from-document";
import { api, readUntilAnswered } from "./api";
import { SaveButton } from "./SaveButton";

type Outcome =
  | { phase: "idle" }
  | { phase: "busy" }
  | { phase: "done"; report: DocumentRecords | undefined }
  | { phase: "failed"; message: string };
/** The last outcome for each document path, this page's life, and the
 * mounted buttons told when it changes: a reply that arrives after the view
 * mounted the button again reaches the button shown. */
const outcomes = new Map<string, Outcome>();
/** Each path's latest submission: a reply to an earlier one is not shown
 * over the latest one's. */
const submissions = new Map<string, number>();
const listeners = new Set<(path: string, outcome: Outcome) => void>();
function keepOutcome(path: string, outcome: Outcome) {
  outcomes.set(path, outcome);
  for (const listener of listeners) listener(path, outcome);
}

/**
 * Plans a design document's headings as records in the open plan version,
 * as the CLI's `plan add --from-document` and MCP's `fromDocument` do: the
 * same change, and the same report, the warning for a private source's
 * document included. `revision` is the one the shown text was read at (never
 * a newer overview's): a document changed since is refused, as an edit
 * begun from it would be.
 */
export function PlanFromDocument({
  path,
  revision,
}: {
  path: string;
  revision: string;
}) {
  const [state, setLocal] = useState<Outcome>(
    () => outcomes.get(path) ?? { phase: "idle" },
  );
  // Kept for the document's path too: planning saves a revision, and the
  // view's refresh that follows mounts this again, which shows it still.
  useEffect(() => {
    const listener = (at: string, outcome: Outcome) => {
      if (at === path) setLocal(outcome);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [path]);
  const setState = (next: Outcome) =>
    next.phase === "done" || next.phase === "failed"
      ? keepOutcome(path, next)
      : setLocal(next);
  // Records are planned into the open version: none open, nothing to plan
  // into (as the Plan versions panel offers "Add records" only then).
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    const request = new AbortController(),
      { signal } = request;
    readUntilAnswered("plan-versions", signal)
      .then((status) => {
        const versions =
          (status as { versions?: { status: string }[] }).versions ?? [];
        if (!signal.aborted) setOpen(versions.some((v) => v.status === "open"));
      })
      .catch(() => {
        if (!signal.aborted) setOpen(false);
      });
    return () => request.abort();
  }, [path, revision]);
  const plan = async () => {
    const submission = (submissions.get(path) ?? 0) + 1;
    submissions.set(path, submission);
    const latest = () => submissions.get(path) === submission;
    setState({ phase: "busy" });
    try {
      const result = (await api("plan-versions", {
        action: "plan",
        fromDocument: path,
        fromDocumentRevision: revision,
      })) as { fromDocument?: DocumentRecords };
      if (latest()) setState({ phase: "done", report: result.fromDocument });
    } catch (error) {
      if (latest())
        setState({
          phase: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
    }
  };
  return (
    <div className="plan-from-document">
      <SaveButton
        type="button"
        disabled={state.phase === "busy" || !open}
        onClick={() => void plan()}
      >
        Plan records from this document
      </SaveButton>
      {open === false && (
        <p className="hint">Start a plan version to plan records into it.</p>
      )}
      {state.phase === "done" && (
        <div role="status" className="plan-from-document-report">
          <p>{reportLine(state.report)}</p>
          {state.report?.privateText && (
            <p className="warning">Warning: {state.report.privateText}</p>
          )}
        </div>
      )}
      {state.phase === "failed" && (
        <p role="alert" className="error">
          {state.message}
        </p>
      )}
    </div>
  );
}

/** What planning the document did, in one line. */
function reportLine(report: DocumentRecords | undefined): string {
  if (!report) return "Planned.";
  const part = (label: string, items: readonly unknown[]) =>
    items.length ? [`${label} ${items.length}`] : [];
  const parts = [
    ...part("created", report.created),
    ...part("updated", report.updated),
    ...part("linked", report.linked),
    ...part("unchanged", report.unchanged),
    ...part("renamed", report.renamed),
    ...part("kept though their heading went", report.removed),
    ...(report.skipped
      ? [
          `${report.skipped} heading${report.skipped === 1 ? "" : "s"} without an ID`,
        ]
      : []),
  ];
  return `Planned from ${report.document}: ${parts.join(", ") || "no headings with IDs"}.`;
}
