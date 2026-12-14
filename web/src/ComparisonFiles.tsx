// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { absolutePath, relativePath } from "./app-helpers";
import type { useComparisonSettings } from "./useAnalysisSelection";

// A file can be in the snapshot even when its source text was omitted.
function sources(run: StudioRun) {
  return new Map(run.report?.snapshot.files.map((f) => [f.file, !!f.text]));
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
  const { fileQuery: query, setFileQuery: setQuery } = settings;
  const before = useMemo(() => sources(previous), [previous]);
  const after = useMemo(() => sources(current), [current]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? files.filter((file) =>
          relativePath(root, file).toLowerCase().includes(needle),
        )
      : files;
  }, [files, query, root]);
  return (
    <section aria-label="Changed files">
      {(files.length > 1 || query) && (
        <input
          type="search"
          className="search"
          aria-label="Search changed files"
          placeholder="Search changed files…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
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
            available: boolean | undefined,
          ) {
            if (available === undefined) return null;
            if (!available || absolutePath(root, path) !== file)
              return <span>{label} source unavailable</span>;
            return (
              <button
                className="text-link"
                data-comparison-source={`file:${label}:${path}`}
                aria-label={`${label} source: ${path}`}
                onClick={() => onInspect(run, { file, start: 0, end: 0 })}
              >
                {label} source ↗
              </button>
            );
          }
          return (
            <article className="comparison-file" key={file}>
              <strong>{path}</strong>
              <span>
                {!before.has(file)
                  ? "Current run only"
                  : !after.has(file)
                    ? "Previous run only"
                    : "Content changed"}
              </span>
              {source(previous, "Previous", before.get(file))}
              {source(current, "Current", after.get(file))}
            </article>
          );
        }}
      </AnalysisList>
    </section>
  );
}
