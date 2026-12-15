// SPDX-License-Identifier: MIT
import { useCallback, useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { absolutePath, relativePath } from "./app-helpers";
import type { useComparisonSettings } from "./useAnalysisSelection";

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

function lineAt(text: string, start: number) {
  const newline = text.indexOf("\n", start);
  if (newline < 0) return { end: text.length, next: text.length + 1 };
  const end = text[newline - 1] === "\r" ? newline - 1 : newline;
  return { end, next: newline + 1 };
}

// Compare one line at a time on demand. Each side keeps its own original
// offsets even when one source uses CRLF and the other uses LF.
function firstDifference(
  file: string,
  text: string,
  other: string | undefined,
): Span {
  const top = { file, start: 0, end: 0 };
  if (!other || text === other) return top;
  let start = 0,
    from = 0;
  while (start <= text.length) {
    const { end, next } = lineAt(text, start);
    const prior = lineAt(other, from);
    if (
      from > other.length ||
      text.slice(start, end) !== other.slice(from, prior.end)
    )
      return { file, start, end };
    start = next;
    from = prior.next;
  }
  // Only the other source has more lines. Leave the cursor at this one's end.
  if (from <= other.length)
    return { file, start: text.length, end: text.length };
  return top;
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
          const previousText = before.get(file)?.text;
          const currentText = after.get(file)?.text;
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
              {source(previous, "Previous", previousText, currentText)}
              {source(current, "Current", currentText, previousText)}
            </article>
          );
        }}
      </AnalysisList>
    </section>
  );
}
