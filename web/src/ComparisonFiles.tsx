// SPDX-License-Identifier: MIT
import { useCallback, useMemo, useRef } from "react";
import type { compareReports } from "../../src/reporting/compare";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { firstLineDifference } from "../../src/shared/lines";
import type { StudioRun } from "../../src/studio/protocol";
import { LinePreview } from "./LinePreview";
import { AnalysisList } from "./AnalysisList";
import { absolutePath, relativePath } from "./app-helpers";
import { narrowingSearch } from "./narrowing-search";
import { findingTraces } from "./TraceLink";
import type {
  FileFindingScope,
  useComparisonSettings,
} from "./useAnalysisSelection";

type Files = Report["snapshot"]["files"];

// Opening source unmounts this panel. Reuse the index while the immutable
// snapshot is retained, and read text only for the visible page.
const indexes = new WeakMap<Files, Map<string, Files[number]>>();
const empty: Files = [];

function sources(run: StudioRun) {
  const files = run.report?.snapshot.files ?? empty;
  const cached = indexes.get(files);
  if (cached) return cached;
  const paths = new Map<string, Files[number]>();
  for (const file of files) paths.set(file.file, file);
  indexes.set(files, paths);
  return paths;
}

function firstDifference(
  file: string,
  text: string,
  other: string | undefined,
): Span {
  const difference = other && firstLineDifference(other, text);
  if (!difference) return { file, start: 0, end: 0 };
  // If only the other version has more lines, leave the cursor at EOF.
  const { start, end } = difference.after ?? {
    start: text.length,
    end: text.length,
  };
  return { file, start, end };
}

type Comparison = ReturnType<typeof compareReports>;
const shortcuts: Record<FileFindingScope, string> = {
  all: "Findings for this file",
  traced: "Findings with a trace",
  added: "New findings for this file",
  notReported: "Findings no longer reported",
};

function findingScope(
  filter: string,
  comparison: Comparison,
): FileFindingScope {
  if (filter === "traced") return filter;
  // Only set a group when the Show findings picker is available to clear it.
  if (
    comparison.added.length &&
    comparison.notReported.length &&
    (filter === "added" || filter === "notReported")
  )
    return filter;
  return "all";
}

type FileCounts = { added: number; notReported: number; traced: boolean };

// CompareView reuses one immutable comparison per direction of the latest
// pair. Keep the file summary with it across source and trace inspections.
const summaries = new WeakMap<
  Comparison,
  {
    counts: Map<string, FileCounts>;
    hasFindingChanges: boolean;
    hasTracedChanges: boolean;
  }
>();

function fileSummary(
  comparison: Comparison,
  current: StudioRun,
  previous: StudioRun,
) {
  const cached = summaries.get(comparison);
  if (cached) return cached;
  const counts = new Map<string, FileCounts>();
  for (const side of ["added", "notReported"] as const) {
    if (!comparison[side].length) continue;
    const traceFor = findingTraces(
      side === "added" ? current.report?.results : previous.report?.results,
    );
    for (const finding of comparison[side]) {
      const file = finding.span.file;
      let count = counts.get(file);
      if (!count) {
        count = { added: 0, notReported: 0, traced: false };
        counts.set(file, count);
      }
      count[side]++;
      count.traced ||= !!traceFor(finding);
    }
  }
  const files = comparison.changedFiles;
  const hasFindingChanges =
    counts.size > 0 && files.some((file) => counts.has(file));
  const hasTracedChanges =
    hasFindingChanges && files.some((file) => counts.get(file)?.traced);
  const summary = { counts, hasFindingChanges, hasTracedChanges };
  summaries.set(comparison, summary);
  return summary;
}

export function ComparisonFiles({
  root,
  comparison,
  onFindings,
  settings,
  current,
  previous,
  onInspect,
}: {
  root: string | undefined;
  comparison: Comparison;
  onFindings: (file: string, scope: FileFindingScope) => void;
  settings: ReturnType<typeof useComparisonSettings>;
  current: StudioRun;
  previous: StudioRun;
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const { fileFilter, setFileFilter } = settings;
  const searchRef = useRef<HTMLInputElement>(null);
  const { changedFiles: files } = comparison;
  const { counts, hasFindingChanges, hasTracedChanges } = fileSummary(
    comparison,
    current,
    previous,
  );
  const { query, change, findings } = fileFilter;
  const scope = findingScope(findings, comparison);
  const shortcut = shortcuts[scope];
  const before = sources(previous);
  const after = sources(current);
  const changeKind = useCallback(
    (file: string) => {
      if (!before.has(file)) return "Current run only";
      if (!after.has(file)) return "Previous run only";
      return "Content changed";
    },
    [before, after],
  );
  const selected = useMemo(() => {
    if (!change && !findings) return files;
    return files.filter((file) => {
      if (findings) {
        const count = counts.get(file);
        if (!count) return false;
        if (findings === "added" && !count.added) return false;
        if (findings === "notReported" && !count.notReported) return false;
        if (findings === "traced" && !count.traced) return false;
      }
      return !change || changeKind(file) === change;
    });
  }, [files, change, changeKind, findings, counts]);
  const search = useMemo(
    () =>
      narrowingSearch(selected, (candidates, needle) => ({
        rows: needle
          ? candidates.filter((file) =>
              relativePath(root, file).toLowerCase().includes(needle),
            )
          : candidates,
      })),
    [selected, root],
  );
  const { rows: matches } = search(query.trim().toLowerCase());
  return (
    <section aria-label="Changed files">
      {(files.length > 1 || query || change || findings) && (
        <>
          <input
            ref={searchRef}
            type="search"
            className="search"
            aria-label="Search changed files"
            placeholder="Search changed files…"
            value={query}
            onChange={(event) =>
              setFileFilter({ ...fileFilter, query: event.target.value })
            }
          />
          <label className="compare-toggle">
            File change
            <select
              value={change}
              onChange={(event) =>
                setFileFilter({ ...fileFilter, change: event.target.value })
              }
            >
              <option value="">All changes</option>
              <option>Content changed</option>
              <option>Current run only</option>
              <option>Previous run only</option>
            </select>
          </label>
          {(hasFindingChanges || findings) && (
            <label className="compare-toggle">
              Finding changes
              <select
                value={findings}
                onChange={(event) =>
                  setFileFilter({ ...fileFilter, findings: event.target.value })
                }
              >
                <option value="">All files</option>
                <option value="any">Any finding change</option>
                <option value="added">New findings</option>
                <option value="notReported">No longer reported</option>
                {(hasTracedChanges || findings === "traced") && (
                  <option value="traced">With a trace</option>
                )}
              </select>
            </label>
          )}
        </>
      )}
      {counts.size > 0 && !hasFindingChanges && (
        <p>All finding changes are in files outside this list.</p>
      )}
      {!matches.length && (
        <>
          <p role="status">No matching files.</p>
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setFileFilter();
              searchRef.current?.focus();
            }}
          >
            Clear all file filters
          </button>
        </>
      )}
      <AnalysisList
        label="Changed file pages"
        rows={matches}
        {...settings.paging("files")}
      >
        {(file) => {
          const path = relativePath(root, file);
          const count = counts.get(file);
          const summary = count
            ? `${count.added} new, ${count.notReported} no longer reported`
            : "No finding changes";
          const previousText = before.get(file)?.text;
          const currentText = after.get(file)?.text;
          const available = absolutePath(root, path) === file;
          function source(
            run: StudioRun,
            label: string,
            text: string | undefined,
            other: string | undefined,
          ) {
            if (text === undefined) return null;
            if (!text || !available)
              return <span>{label} source unavailable</span>;
            return (
              <button
                className="text-link"
                data-comparison-source={`file:${label}:${path}`}
                aria-label={`${label} source: ${path}`}
                onClick={() =>
                  onInspect(run, firstDifference(file, text, other))
                }
              >
                {label} source ↗
              </button>
            );
          }
          return (
            <article className="comparison-file" key={file}>
              <strong>{path}</strong>
              <span>{changeKind(file)}</span>
              {hasFindingChanges && <span>{summary}</span>}
              {count && (
                <button
                  className="text-link"
                  aria-label={`${shortcut} · ${path}`}
                  aria-description={scope === "traced" ? undefined : summary}
                  onClick={() => onFindings(file, scope)}
                >
                  {shortcut}
                </button>
              )}
              {source(previous, "Previous", previousText, currentText)}
              {source(current, "Current", currentText, previousText)}
              {available && previousText && currentText && (
                <LinePreview
                  path={path}
                  previous={previousText}
                  current={currentText}
                />
              )}
            </article>
          );
        }}
      </AnalysisList>
    </section>
  );
}
