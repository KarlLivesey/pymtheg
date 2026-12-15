// SPDX-License-Identifier: MIT
import { useCallback, useMemo } from "react";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { absolutePath, relativePath } from "./app-helpers";
import type { useComparisonSettings } from "./useAnalysisSelection";

// A file can be in the snapshot even when its source text was omitted.
function sources(run: StudioRun) {
  return new Map(run.report?.snapshot.files.map((f) => [f.file, f.text]));
}

// Compare only the two sources the user opens. Treat LF and CRLF alike
// while keeping each side's original offsets for the snapshot editor.
function firstDifference(
  file: string,
  text: string,
  other: string | undefined,
): Span {
  const top = { file, start: 0, end: 0 };
  if (!other || text === other) return top;
  let start = 0;
  let i = 0,
    j = 0;
  while (i < text.length && j < other.length) {
    if (text.startsWith("\r\n", i)) i++;
    if (other.startsWith("\r\n", j)) j++;
    if (text[i] !== other[j]) break;
    if (text[i] === "\n") start = i + 1;
    i++;
    j++;
  }
  if (i === text.length && j === other.length) return top;
  const newline = text.indexOf("\n", start);
  let end = newline < 0 ? text.length : newline;
  if (end > start && text[end - 1] === "\r") end--;
  return { file, start, end };
}

export function ComparisonFiles({
  root,
  files,
  settings,
  current,
  previous,
  onInspect,
}: {
  root: string | undefined;
  files: string[];
  settings: ReturnType<typeof useComparisonSettings>;
  current: StudioRun;
  previous: StudioRun;
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const { fileFilter, setFileFilter } = settings;
  const { query, change } = fileFilter;
  const before = useMemo(() => sources(previous), [previous]);
  const after = useMemo(() => sources(current), [current]);
  const changeKind = useCallback(
    (file: string) => {
      if (!before.has(file)) return "Current run only";
      if (!after.has(file)) return "Previous run only";
      return "Content changed";
    },
    [before, after],
  );
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle && !change) return files;
    return files.filter(
      (file) =>
        (!change || changeKind(file) === change) &&
        (!needle || relativePath(root, file).toLowerCase().includes(needle)),
    );
  }, [files, query, root, change, changeKind]);
  return (
    <section aria-label="Changed files">
      {(files.length > 1 || query || change) && (
        <>
          <input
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
        </>
      )}
      {!matches.length && <p role="status">No matching files.</p>}
      <AnalysisList
        label="Changed file pages"
        rows={matches}
        {...settings.paging("files")}
      >
        {(file) => {
          const path = relativePath(root, file);
          function source(
            run: StudioRun,
            label: string,
            text: string | undefined,
            other: string | undefined,
          ) {
            if (text === undefined) return null;
            if (!text || absolutePath(root, path) !== file)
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
              {source(previous, "Previous", before.get(file), after.get(file))}
              {source(current, "Current", after.get(file), before.get(file))}
            </article>
          );
        }}
      </AnalysisList>
    </section>
  );
}
