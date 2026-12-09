// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { DocumentRecords } from "../../src/architecture/plan-from-document";
import { api } from "./api";

/**
 * Plans a design document's headings as records in the open plan version,
 * as the CLI's `plan add --from-document` and MCP's `fromDocument` do: the
 * same change, and the same report, the warning for a private source's
 * document included.
 */
export function PlanFromDocument({ path }: { path: string }) {
  const [state, setState] = useState<
    | { phase: "idle" }
    | { phase: "busy" }
    | { phase: "done"; report: DocumentRecords | undefined }
    | { phase: "failed"; message: string }
  >({ phase: "idle" });
  const plan = async () => {
    setState({ phase: "busy" });
    try {
      const result = (await api("plan-versions", {
        action: "plan",
        fromDocument: path,
      })) as { fromDocument?: DocumentRecords };
      setState({ phase: "done", report: result.fromDocument });
    } catch (error) {
      setState({
        phase: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return (
    <div className="plan-from-document">
      <button
        type="button"
        className="button secondary"
        disabled={state.phase === "busy"}
        onClick={() => void plan()}
      >
        Plan records from this document
      </button>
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
