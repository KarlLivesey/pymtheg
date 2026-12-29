// SPDX-License-Identifier: MIT
import { useMemo, type RefObject } from "react";
import type { Finding } from "../../src/shared/identity";
import type { InspectComparison } from "./run-navigation";
import { findingTraces, TraceLink, traceTargets } from "./TraceLink";
import type { StudioRun } from "../../src/studio/protocol";
import {
  FindingFileFilter,
  FindingSeverityFilter,
  multipleFindingFiles,
  selectFindings,
  startsFindingFile,
} from "./FindingFilters";
import { AnalysisList } from "./AnalysisList";
import { relativePath } from "./app-helpers";
import { narrowingSearch } from "./narrowing-search";
import { useSnapshotLocation } from "./useSnapshotLocation";
import type { useComparisonSettings } from "./useAnalysisSelection";
import { Button } from "./ui/Button";

const severityLabels = { error: "Error", warning: "Warning", info: "Info" };

function comparedFindingSearch(rows: Finding[], root: string | undefined) {
  return narrowingSearch(rows, (candidates, needle) => {
    if (!needle) return { rows: candidates };
    return {
      rows: candidates.filter(
        ({ code, message, span }) =>
          code.toLowerCase().includes(needle) ||
          message.toLowerCase().includes(needle) ||
          relativePath(root, span.file).toLowerCase().includes(needle),
      ),
    };
  });
}

export function ComparisonFindings({
  searchRef,
  onFilterFile,
  root,
  current,
  previous,
  added,
  notReported,
  settings,
  onInspect,
}: {
  onFilterFile: (file: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  root: string | undefined;
  current: StudioRun;
  previous: StudioRun;
  added: Finding[];
  notReported: Finding[];
  settings: ReturnType<typeof useComparisonSettings>;
  onInspect: InspectComparison;
}) {
  const {
    findingQuery: query,
    findingGroup: group,
    findingFile: file,
    findingSeverity: severity,
    tracedOnly,
  } = settings;
  const needle = query.trim().toLowerCase();
  const filtered =
    !!group || severity !== "all" || file !== null || !!needle || tracedOnly;
  const currentResults = current.report?.results;
  const previousResults = previous.report?.results;
  const hasTraces =
    (added.length > 0 && traceTargets(currentResults).size > 0) ||
    (notReported.length > 0 && traceTargets(previousResults).size > 0);
  const multipleFiles = useMemo(
    () => multipleFindingFiles(added, notReported),
    [added, notReported],
  );
  const filterFile = multipleFiles && file === null ? onFilterFile : undefined;
  const search = useMemo(() => {
    function searchFor(rows: Finding[], results: typeof currentResults) {
      // Filter each group only when shown, then reuse it across group switches.
      let groupSearch: ReturnType<typeof comparedFindingSearch> | undefined;
      return (term: string) => {
        if (!groupSearch) {
          const selected = selectFindings(rows, severity, file);
          groupSearch = comparedFindingSearch(
            tracedOnly && selected.length
              ? selected.filter(findingTraces(results))
              : selected,
            root,
          );
        }
        return groupSearch(term);
      };
    }
    return {
      added: searchFor(added, currentResults),
      notReported: searchFor(notReported, previousResults),
    };
  }, [
    added,
    notReported,
    currentResults,
    previousResults,
    severity,
    file,
    tracedOnly,
    root,
  ]);
  const matches = {
    added: group === "notReported" ? [] : search.added(needle).rows,
    notReported: group === "added" ? [] : search.notReported(needle).rows,
  };
  const count = matches.added.length + matches.notReported.length;
  // Here each stands by itself: several of one title are several rows.
  const all = [...added, ...notReported],
    faults = all.filter((one) => one.severity === "error").length,
    counts = { faults, looks: all.length - faults };
  return (
    <>
      {(added.length > 0 || notReported.length > 0 || query) && (
        <div className="filter-bar finding-filters">
          <FindingSeverityFilter
            counts={counts}
            value={severity}
            onChange={settings.setFindingSeverity}
          />
          {added.length > 0 && notReported.length > 0 && (
            <label className="compare-toggle">
              Show findings
              <select
                value={group}
                onChange={(event) =>
                  settings.setFindingGroup(event.target.value)
                }
              >
                <option value="">Both groups</option>
                <option value="added">New findings</option>
                <option value="notReported">No longer reported</option>
              </select>
            </label>
          )}
          <input
            ref={searchRef}
            type="search"
            className="search"
            aria-label="Search compared findings"
            placeholder="Search findings by file, code or message…"
            value={query}
            onChange={(event) => settings.setFindingQuery(event.target.value)}
          />
          {hasTraces && (
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={tracedOnly}
                onChange={(event) =>
                  settings.setTracedOnly(event.target.checked)
                }
              />
              With a trace
            </label>
          )}
        </div>
      )}
      {file !== null && (
        <FindingFileFilter
          path={relativePath(root, file)}
          onClear={() => {
            settings.setFindingFile(null);
            searchRef.current?.focus();
          }}
        />
      )}
      <div role="status">
        {filtered &&
          (count === 0
            ? "No matching findings."
            : `Matching findings · ${matches.added.length} new, ${matches.notReported.length} no longer reported`)}
      </div>
      {filtered && count === 0 && (
        <button
          className="text-link"
          onClick={() => {
            settings.resetFindingFilters();
            searchRef.current?.focus();
          }}
        >
          Clear all finding filters
        </button>
      )}
      {(!filtered || matches.added.length > 0) && (
        <>
          <h3>New findings</h3>
          {matches.added.length ? (
            <FindingRows
              root={root}
              run={current}
              side="current"
              settings={settings}
              findings={matches.added}
              onInspect={onInspect}
              onFilterFile={filterFile}
            />
          ) : (
            <p>No new findings in this report.</p>
          )}
        </>
      )}
      {(!filtered || matches.notReported.length > 0) && (
        <>
          <h3>No longer reported</h3>
          {matches.notReported.length ? (
            <FindingRows
              root={root}
              run={previous}
              side="previous"
              settings={settings}
              findings={matches.notReported}
              onInspect={onInspect}
              onFilterFile={filterFile}
            />
          ) : (
            <p>No findings disappeared from this report.</p>
          )}
        </>
      )}
    </>
  );
}

function FindingRows({
  root,
  run,
  side,
  settings,
  findings,
  onFilterFile,
  onInspect,
}: {
  root: string | undefined;
  run: StudioRun;
  side: "current" | "previous";
  settings: ReturnType<typeof useComparisonSettings>;
  findings: Finding[];
  onFilterFile: ((file: string) => void) | undefined;
  onInspect: InspectComparison;
}) {
  const locate = useSnapshotLocation(root, run.report);
  const results = run.report?.results;
  const traceFor = useMemo(() => findingTraces(results), [results]);
  const label =
    side === "current" ? "New finding pages" : "No longer reported pages";
  return (
    <AnalysisList label={label} rows={findings} {...settings.paging(side)}>
      {(finding, i) => {
        const { code, message, span, severity } = finding;
        const location = locate(span);
        const startsFile = startsFindingFile(
          findings,
          i,
          settings.starts[side],
        );
        const content = (
          <>
            <strong>{severityLabels[severity]}</strong> · {code}: {message}
            <span>
              {location.label} ·{" "}
              {location.available
                ? `View ${side} source ↗`
                : `${side} source unavailable`}
            </span>
          </>
        );
        return (
          <div className="comparison-finding" key={i}>
            {location.available ? (
              <Button
                data-comparison-source={`finding:${side}:${i}:${code}:${location.label}`}
                onClick={() => onInspect(run, span)}
              >
                {content}
              </Button>
            ) : (
              content
            )}
            <TraceLink
              result={traceFor(finding)}
              comparisonSource={`trace:${side}:${i}`}
              onTrace={(traceProperty) => onInspect(run, { traceProperty })}
            />
            {onFilterFile && startsFile && (
              <button
                className="text-link"
                aria-label={`Only this file · ${relativePath(root, span.file)}`}
                onClick={() => onFilterFile(span.file)}
              >
                Only this file
              </button>
            )}
          </div>
        );
      }}
    </AnalysisList>
  );
}
