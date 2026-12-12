// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Finding, Span } from "../../src/shared/identity";
import { lineOf, lineStarts } from "../../src/shared/lines";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { absolutePath, relativePath } from "./app-helpers";

export function ComparisonFindings({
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
