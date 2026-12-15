// SPDX-License-Identifier: MIT
// The Findings analysis view: caller findings, the severity filter and
// search, and each finding explained with a link to its source.
import { useMemo, useRef, type ReactNode } from "react";
import {
  findingPresenter,
  scenarioGuidance,
} from "../../src/reporting/explain";
import type { Report } from "../../src/reporting/report";
import type { Finding, Span } from "../../src/shared/identity";
import { basename, relativePath } from "./app-helpers";
import {
  FindingFileFilter,
  multipleFindingFiles,
  startsFindingFile,
} from "./FindingFileFilter";
import { FindingCard } from "./FindingCard";
import { AnalysisList } from "./AnalysisList";
import { findingTraces, TraceLink } from "./TraceLink";
import { snapshotSource } from "./useSnapshotLocation";

const severityOrder = { error: 0, warning: 1, info: 2 };

type FindingPaging = { initialRow: number; onMove: (start: number) => void };

function findingSearch(rows: Finding[]) {
  let previous = "";
  let matches = rows;
  return (needle: string) => {
    if (needle === previous) return matches;
    // A longer query containing the last one cannot bring back excluded rows.
    const candidates = needle.includes(previous) ? matches : rows;
    matches = needle
      ? candidates.filter((d) =>
          `${d.code} ${d.message} ${d.span.file}`
            .toLowerCase()
            .includes(needle),
        )
      : rows;
    previous = needle;
    return matches;
  };
}

function FindingList({
  label,
  findings,
  paging,
  explain,
  actions,
  onJump,
}: {
  label: string;
  findings: Report["diagnostics"];
  paging?: FindingPaging;
  explain: ReturnType<typeof findingPresenter>;
  actions?: (finding: Finding, index: number) => ReactNode;
  onJump: (span: Span) => void;
}) {
  return (
    <AnalysisList label={label} rows={findings} {...paging}>
      {(d, i) => (
        <FindingCard
          key={`${d.code}-${d.span.start}-${i}`}
          diagnostic={d}
          actions={actions?.(d, i)}
          explain={explain}
          relatedLabel={`Related declarations for ${d.code} in ${label}, item ${i + 1}`}
          onJump={onJump}
        />
      )}
    </AnalysisList>
  );
}

export function FindingsView({
  root,
  report,
  paging,
  file,
  filter,
  onFilter,
  findingFile,
  onFindingFile,
  onResetFilters,
  query,
  onQuery,
  onJump,
  onTrace,
  onEditScenario,
  onCheck,
}: {
  root: string | undefined;
  report: Report | null;
  paging: FindingPaging;
  file: string;
  filter: string;
  onFilter: (filter: string) => void;
  findingFile: string | null;
  onFindingFile: (path: string | null) => void;
  onResetFilters: () => void;
  query: string;
  onQuery: (query: string) => void;
  onJump: (span: Span) => void;
  onTrace: (propertyId: string) => void;
  onEditScenario: (() => void) | undefined;
  onCheck: () => void;
}) {
  const diagnostics = report?.diagnostics;
  const results = report?.results;
  const traceFor = useMemo(() => findingTraces(results), [results]);
  const ordered = useMemo(
    () =>
      [...(diagnostics ?? [])].sort(
        (a, b) => severityOrder[a.severity] - severityOrder[b.severity],
      ),
    [diagnostics],
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const multipleFiles = useMemo(() => multipleFindingFiles(ordered), [ordered]);
  const selected = useMemo(() => {
    if (filter === "all" && findingFile === null) return ordered;
    return ordered.filter(
      (d) =>
        (filter === "all" || d.severity === filter) &&
        (findingFile === null || d.span.file === findingFile),
    );
  }, [ordered, filter, findingFile]);
  function selectFile(path: string | null) {
    onFindingFile(path);
    if (path !== null) onQuery("");
    searchRef.current?.focus();
  }
  const search = useMemo(() => findingSearch(selected), [selected]);
  const findings = search(query.toLowerCase());
  const filtered = filter !== "all" || findingFile !== null || query !== "";
  const explain = useMemo(
    () =>
      report
        ? findingPresenter(report, snapshotSource(root, report.snapshot.files))
        : null,
    [report, root],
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
              aria-pressed={filter === x}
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
          ref={searchRef}
          className="search"
          aria-label="Search findings"
          placeholder="Search findings…"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </div>
      {findingFile !== null && (
        <FindingFileFilter
          path={relativePath(root, findingFile)}
          onClear={() => selectFile(null)}
        />
      )}
      <div className="muted" role="status">
        {filtered &&
          ordered.length > 0 &&
          `Matching findings · ${findings.length} of ${ordered.length}`}
      </div>
      {explain && findings.length > 0 && (
        <FindingList
          label="Findings"
          findings={findings}
          paging={paging}
          explain={explain}
          actions={(d, i) => (
            <>
              {multipleFiles &&
                findingFile === null &&
                startsFindingFile(findings, i, paging.initialRow) && (
                  <button
                    className="text-link finding-file"
                    onClick={() => selectFile(d.span.file)}
                  >
                    Only this file · {relativePath(root, d.span.file)}
                  </button>
                )}
              <TraceLink result={traceFor(d)} onTrace={onTrace} />
              {onEditScenario && scenarioGuidance(d) && (
                <button className="text-link" onClick={onEditScenario}>
                  Edit run scenario
                </button>
              )}
            </>
          )}
          onJump={onJump}
        />
      )}
      {findings.length === 0 && ordered.length > 0 && (
        <div className="empty-state">
          <h2>No findings in this view</h2>
          <button
            className="button"
            onClick={() => {
              onResetFilters();
              searchRef.current?.focus();
            }}
          >
            Clear all filters
          </button>
        </div>
      )}
      {ordered.length === 0 && (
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
