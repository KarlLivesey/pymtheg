// SPDX-License-Identifier: MIT
import { useMemo, type RefObject } from "react";
import type { Finding, Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { relativePath } from "./app-helpers";
import { useSnapshotLocation } from "./useSnapshotLocation";
import type { useComparisonSettings } from "./useAnalysisSelection";

export function ComparisonFindings({
  searchRef,
  root,
  current,
  previous,
  added,
  notReported,
  settings,
  onInspect,
}: {
  searchRef: RefObject<HTMLInputElement | null>;
  root: string | undefined;
  current: StudioRun;
  previous: StudioRun;
  added: Finding[];
  notReported: Finding[];
  settings: ReturnType<typeof useComparisonSettings>;
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const { findingQuery: query, findingFile: file } = settings;
  const needle = query.trim().toLowerCase();
  const filtered = file !== null || !!needle;
  const selected = useMemo(() => {
    if (file === null) return { added, notReported };
    const inFile = ({ span }: Finding) => span.file === file;
    return {
      added: added.filter(inFile),
      notReported: notReported.filter(inFile),
    };
  }, [added, notReported, file]);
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
        <input
          ref={searchRef}
          type="search"
          className="search"
          aria-label="Search compared findings"
          placeholder="Search findings by file, code or message…"
          value={query}
          onChange={(event) => settings.setFindingQuery(event.target.value)}
        />
      )}
      {file !== null && (
        <div className="comparison-file">
          <strong>{relativePath(root, file)}</strong>
          <button
            className="text-link"
            onClick={() => {
              settings.setFindingFile(null);
              searchRef.current?.focus();
            }}
          >
            Clear file filter
          </button>
        </div>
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
  onInspect,
}: {
  root: string | undefined;
  run: StudioRun;
  side: "current" | "previous";
  settings: ReturnType<typeof useComparisonSettings>;
  findings: Finding[];
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const locate = useSnapshotLocation(root, run.report);
  const label =
    side === "current" ? "New finding pages" : "No longer reported pages";
  return (
    <AnalysisList label={label} rows={findings} {...settings.paging(side)}>
      {({ code, message, span }, i) => {
        const location = locate(span);
        if (!location.available)
          return (
            <div className="comparison-finding" key={i}>
              {code}: {message}
              <span>
                {location.label} · {side} source unavailable
              </span>
            </div>
          );
        return (
          <button
            className="comparison-finding"
            key={i}
            data-comparison-source={`finding:${side}:${i}:${code}:${location.label}`}
            onClick={() => onInspect(run, span)}
          >
            {code}: {message}
            <span>
              {location.label} · View {side} source ↗
            </span>
          </button>
        );
      }}
    </AnalysisList>
  );
}
