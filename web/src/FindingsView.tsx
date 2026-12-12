// SPDX-License-Identifier: MIT
// The Findings analysis view: caller findings, the severity filter and
// search, and each finding explained with a link to its source.
import { useMemo, useRef, useState } from "react";
import { findingPresenter } from "../../src/reporting/explain";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { basename } from "./app-helpers";
import { FindingCard } from "./FindingCard";
import { useChanged } from "./useChanged";

const pageSize = 25;

function FindingList({
  label,
  findings,
  explain,
  onJump,
}: {
  label: string;
  findings: Report["diagnostics"];
  explain: ReturnType<typeof findingPresenter>;
  onJump: (span: Span) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(0);
  if (useChanged([findings]) && start) setStart(0);
  const end = Math.min(start + pageSize, findings.length);
  function move(to: number) {
    if (to < 0 || to >= findings.length) return;
    list.current?.scrollIntoView({ block: "start" });
    setStart(to);
  }
  return (
    <div ref={list}>
      {findings.length > pageSize && (
        <nav className="finding-pager" aria-label={label}>
          <button
            className="text-link"
            aria-disabled={start === 0}
            onClick={() => move(start - pageSize)}
          >
            Previous
          </button>
          <span role="status">
            {start + 1}–{end} of {findings.length}
          </span>
          <button
            className="text-link"
            aria-disabled={end === findings.length}
            onClick={() => move(end)}
          >
            Next
          </button>
        </nav>
      )}
      {findings.slice(start, end).map((d, i) => (
        <FindingCard
          key={`${d.code}-${d.span.start}-${start + i}`}
          finding={explain(d)}
          onJump={onJump}
        />
      ))}
    </div>
  );
}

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
  const findings = useMemo(
    () =>
      [...(report?.diagnostics ?? [])]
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
        ),
    [report, filter, query],
  );
  const explain = useMemo(
    () => (report ? findingPresenter(report) : null),
    [report],
  );
  return (
    <>
      {explain &&
        report?.consumers &&
        report.consumers.diagnostics.length > 0 && (
          <details className="consumer-findings">
            <summary>
              Related-file findings: {report.consumers.diagnostics.length}{" "}
              {report.consumers.diagnostics.length === 1
                ? "finding"
                : "findings"}
            </summary>
            <p>
              These files import the selected design. This list includes
              confirmed dependencies and unresolved references. Their findings
              are separate from this file’s check result.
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
            <FindingList
              label="Related-file findings"
              findings={report.consumers.diagnostics}
              explain={explain}
              onJump={onJump}
            />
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
      {explain && findings.length > 0 && (
        <FindingList
          label="Findings"
          findings={findings}
          explain={explain}
          onJump={onJump}
        />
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
