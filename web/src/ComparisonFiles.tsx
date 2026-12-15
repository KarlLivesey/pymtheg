// SPDX-License-Identifier: MIT
import { useCallback, useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { firstLineDifference } from "../../src/shared/lines";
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

function LinePreview({
  path,
  previous,
  current,
}: {
  path: string;
  previous: string;
  current: string;
}) {
  const [open, setOpen] = useState(false);
  const preview = useMemo(
    () => open && previewLines(previous, current),
    [open, previous, current],
  );
  return (
    <details
      className="line-preview"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label={`First differing line in ${path}`}>
        First differing line
      </summary>
      {preview}
    </details>
  );
}

function characterAt(text: string, offset: number) {
  const point = text.codePointAt(offset);
  if (point === undefined) return "end of line";
  const character = String.fromCodePoint(point);
  if (character === " ") return "space";
  if (character === "\t") return "tab";
  if (character === "\u00a0") return "non-breaking space";
  if (/\s/u.test(character))
    return "U+" + point.toString(16).toUpperCase().padStart(4, "0");
  return `“${character}”`;
}

function previewLines(previous: string, current: string) {
  const difference = firstLineDifference(previous, current);
  if (!difference)
    return <p>Recorded lines match when LF and CRLF are treated alike.</p>;
  const { line, before, after } = difference;
  const left = before && previous.slice(before.start, before.end);
  const right = after && current.slice(after.start, after.end);

  // Keep the edit visible even on a very long line.
  let common = 0;
  const width = 240;
  let whitespace;
  if (left !== undefined && right !== undefined) {
    while (common < left.length && left[common] === right[common]) common++;
    if (/\s/u.test(left.charAt(common)) || /\s/u.test(right.charAt(common)))
      whitespace = `Column ${common + 1} changed from ${characterAt(left, common)} to ${characterAt(right, common)}.`;
  }
  const offset =
    Math.max(left?.length ?? 0, right?.length ?? 0) > width
      ? Math.max(0, common - 80)
      : 0;

  function row(side: string, text: string | undefined) {
    if (text === undefined) return <div>{side} · End of file</div>;
    const label = `${side} · Line ${line}`;
    if (!text) return <div>{label} · Empty line</div>;
    // Don't split a surrogate pair at either edge of the excerpt.
    const boundary = (index: number) =>
      (text.codePointAt(index - 1) ?? 0) > 0xffff ? index - 1 : index;
    const start = boundary(offset);
    const end = boundary(Math.min(text.length, start + width));
    return (
      <div>
        {label}
        <pre>
          {start > 0 && "…"}
          {text.slice(start, end)}
          {end < text.length && "…"}
        </pre>
      </div>
    );
  }
  return (
    <>
      {whitespace && <p>{whitespace}</p>}
      {row("Previous", left)}
      {row("Current", right)}
    </>
  );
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
