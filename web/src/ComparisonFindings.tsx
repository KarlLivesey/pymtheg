// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Finding, Span } from "../../src/shared/identity";
import { lineOf, lineStarts } from "../../src/shared/lines";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { absolutePath, relativePath } from "./app-helpers";

export function ComparisonFindings({
  root,
  current,
  previous,
  added,
  notReported,
  query,
  setQuery,
  onInspect,
}: {
  root: string | undefined;
  current: StudioRun;
  previous: StudioRun;
  added: Finding[];
  notReported: Finding[];
  query: string;
  setQuery: (query: string) => void;
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return { added, notReported };
    const include = ({ code, message, span }: Finding) =>
      code.toLowerCase().includes(needle) ||
      message.toLowerCase().includes(needle) ||
      relativePath(root, span.file).toLowerCase().includes(needle);
    return {
      added: added.filter(include),
      notReported: notReported.filter(include),
    };
  }, [added, notReported, root, needle]);
  const count = matches.added.length + matches.notReported.length;
  return (
    <>
      {(added.length > 0 || notReported.length > 0 || query) && (
        <input
          type="search"
          className="search"
          aria-label="Search compared findings"
          placeholder="Search findings by file, code or message…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div role="status">
        {needle &&
          (count === 0
            ? "No matching findings."
            : `Matching findings · ${matches.added.length} new, ${matches.notReported.length} no longer reported`)}
      </div>
      {(!needle || matches.added.length > 0) && (
        <>
          <h3>New findings</h3>
          {matches.added.length ? (
            <FindingRows
              root={root}
              run={current}
              side="current"
              findings={matches.added}
              onInspect={onInspect}
            />
          ) : (
            <p>No new findings in this report.</p>
          )}
        </>
      )}
      {(!needle || matches.notReported.length > 0) && (
        <>
          <h3>No longer reported</h3>
          {matches.notReported.length ? (
            <FindingRows
              root={root}
              run={previous}
              side="previous"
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
  findings,
  onInspect,
}: {
  root: string | undefined;
  run: StudioRun;
  side: "current" | "previous";
  findings: Finding[];
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const files = run.report?.snapshot.files;
  const sources = useMemo(() => {
    const index = new Map<string, { text: string; starts?: number[] } | null>();
    for (const { file, text } of files ?? [])
      index.set(file, index.has(file) ? null : { text });
    return index;
  }, [files]);
  const label =
    side === "current" ? "New finding pages" : "No longer reported pages";
  return (
    <AnalysisList label={label} rows={findings}>
      {({ code, message, span }, i) => {
        const path = relativePath(root, span.file);
        const source = sources.get(span.file);
        if (
          !source?.text ||
          absolutePath(root, path) !== span.file ||
          span.start < 0 ||
          span.end < span.start ||
          span.end > source.text.length
        )
          return (
            <div className="comparison-finding" key={i}>
              {code}: {message}
              <span>
                {path} · offset {span.start} · {side} source unavailable
              </span>
            </div>
          );
        // Index only files reached by a displayed page, within this snapshot.
        const starts = (source.starts ??= lineStarts(source.text));
        const line = lineOf(starts, span.start);
        const column = span.start - starts[line - 1]! + 1;
        return (
          <button
            className="comparison-finding"
            key={i}
            onClick={() => onInspect(run, span)}
          >
            {code}: {message}
            <span>
              {path}:{line}:{column} · View {side} source ↗
            </span>
          </button>
        );
      }}
    </AnalysisList>
  );
}
