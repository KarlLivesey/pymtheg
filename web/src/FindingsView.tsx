// SPDX-License-Identifier: MIT
// The Findings analysis view: caller findings, the severity filter and
// search, and each finding explained with a link to its source.
import { useMemo } from "react";
import { findingPresenter } from "../../src/reporting/explain";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { basename } from "./app-helpers";
import { FindingCard } from "./FindingCard";

export function FindingsView({
  report,
  file,
  filter,
  onFilter,
  query,
  onQuery,
  onJump,
  onCheck,
}: {
  report: Report | null;
  file: string;
  filter: string;
  onFilter: (filter: string) => void;
  query: string;
  onQuery: (query: string) => void;
  onJump: (span: Span) => void;
  onCheck: () => void;
}) {
  const findings = [...(report?.diagnostics ?? [])]
    .sort(
      (a, b) =>
        ({ error: 0, warning: 1, info: 2 })[a.severity] -
        { error: 0, warning: 1, info: 2 }[b.severity],
    )
    .filter(
      (d) =>
        (filter === "all" || d.severity === filter) &&
        `${d.code} ${d.message} ${d.span.file}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
  const explain = useMemo(
    () => (report ? findingPresenter(report) : null),
    [report],
  );
  return (
    <>
      {report?.consumers && report.consumers.diagnostics.length > 0 && (
        <details className="consumer-findings">
          <summary>
            Related-file findings: {report.consumers.diagnostics.length}{" "}
            {report.consumers.diagnostics.length === 1 ? "finding" : "findings"}
          </summary>
          <p>
            These files import the selected design. This list includes confirmed
            dependencies and unresolved references. Their findings are separate
            from this file’s check result.
          </p>
          {!!report.consumers.incompleteFiles?.length && (
            <p>
              Caller checks are incomplete for{" "}
              {report.consumers.incompleteFiles
                .map((file) => basename(file))
                .join(", ")}
              . Repair these source files to discover their callers and
              obligations.
            </p>
          )}
          {report.consumers.diagnostics
            .slice(0, 200)
            .map(
              (d, i) =>
                explain && (
                  <FindingCard
                    key={`consumer-${i}`}
                    finding={explain(d)}
                    onJump={onJump}
                  />
                ),
            )}
          {report.consumers.diagnostics.length > 200 && (
            <p>
              Showing the first 200 caller findings. Open the affected files to
              check them directly.
            </p>
          )}
        </details>
      )}
      <div className="filter-bar">
        <div className="segments">
          {["all", "error", "warning", "info"].map((x) => (
            <button
              key={x}
              className={filter === x ? "active" : ""}
              onClick={() => onFilter(x)}
            >
              {x === "all"
                ? "All"
                : x === "error"
                  ? "Errors"
                  : x === "warning"
                    ? "Review"
                    : "Info"}
            </button>
          ))}
        </div>
        <input
          className="search"
          aria-label="Search findings"
          placeholder="Search findings…"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </div>
      {findings
        .slice(0, 200)
        .map(
          (d, i) =>
            explain && (
              <FindingCard
                key={`${d.code}-${d.span.start}-${i}`}
                finding={explain(d)}
                onJump={onJump}
              />
            ),
        )}
      {findings.length > 200 && (
        <p className="muted">
          Showing 200 of {findings.length} findings. Narrow the search to
          inspect more.
        </p>
      )}
      {!findings.length && (
        <div className="empty-state">
          <span className="empty-symbol">◇</span>
          <h2>
            {report ? "No findings in this view" : "Describe, check, refine"}
          </h2>
          <p>
            {report
              ? "Review the evidence and pending checks to understand what was established."
              : "Run a check to explore your design’s types, effects, lifecycles and work."}
          </p>
          {!report && (
            <button
              className="button primary"
              onClick={onCheck}
              disabled={!file}
            >
              Check this specification
            </button>
          )}
        </div>
      )}
    </>
  );
}
