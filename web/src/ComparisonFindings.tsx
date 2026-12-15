// SPDX-License-Identifier: MIT
import { useMemo, type RefObject } from "react";
import type { Finding, Span } from "../../src/shared/identity";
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
import { useSnapshotLocation } from "./useSnapshotLocation";
import type { useComparisonSettings } from "./useAnalysisSelection";

const severityLabels = { error: "Error", warning: "Warning", info: "Info" };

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
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const {
    findingQuery: query,
    findingFile: file,
    findingSeverity: severity,
  } = settings;
  const needle = query.trim().toLowerCase();
  const filtered = severity !== "all" || file !== null || !!needle;
  const multipleFiles = useMemo(
    () => multipleFindingFiles(added, notReported),
    [added, notReported],
  );
  const filterFile = multipleFiles && file === null ? onFilterFile : undefined;
  const selected = useMemo(
    () => ({
      added: selectFindings(added, severity, file),
      notReported: selectFindings(notReported, severity, file),
    }),
    [added, notReported, severity, file],
  );
  const matches = useMemo(() => {
    if (!needle) return selected;
    function include({ code, message, span }: Finding) {
      return (
        code.toLowerCase().includes(needle) ||
        message.toLowerCase().includes(needle) ||
        relativePath(root, span.file).toLowerCase().includes(needle)
      );
    }
    return {
      added: selected.added.filter(include),
      notReported: selected.notReported.filter(include),
    };
  }, [selected, root, needle]);
  const count = matches.added.length + matches.notReported.length;
  return (
    <>
      {(added.length > 0 || notReported.length > 0 || query) && (
        <div className="filter-bar finding-filters">
          <FindingSeverityFilter
            value={severity}
            onChange={settings.setFindingSeverity}
          />
          <input
            ref={searchRef}
            type="search"
            className="search"
            aria-label="Search compared findings"
            placeholder="Search findings by file, code or message…"
            value={query}
            onChange={(event) => settings.setFindingQuery(event.target.value)}
          />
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
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const locate = useSnapshotLocation(root, run.report);
  const label =
    side === "current" ? "New finding pages" : "No longer reported pages";
  return (
    <AnalysisList label={label} rows={findings} {...settings.paging(side)}>
      {({ code, message, span, severity }, i) => {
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
              <button
                data-comparison-source={`finding:${side}:${i}:${code}:${location.label}`}
                onClick={() => onInspect(run, span)}
              >
                {content}
              </button>
            ) : (
              content
            )}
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
