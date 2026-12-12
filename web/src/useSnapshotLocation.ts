// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { lineOf, lineStarts } from "../../src/shared/lines";
import { absolutePath, relativePath } from "./app-helpers";

export function useSnapshotLocation(
  root: string | undefined,
  report: Report | null | undefined,
) {
  const files = report?.snapshot.files;
  const sources = useMemo(() => {
    const index = new Map<string, { text: string; starts?: number[] } | null>();
    for (const { file, text } of files ?? [])
      index.set(file, index.has(file) ? null : { text });
    return index;
  }, [files]);
  return (span: Span) => {
    const path = relativePath(root, span.file);
    const source = sources.get(span.file);
    if (
      !source?.text ||
      absolutePath(root, path) !== span.file ||
      span.start < 0 ||
      span.end < span.start ||
      span.end > source.text.length
    )
      return { available: false, label: `${path} · offset ${span.start}` };
    // Index only files reached by a displayed page, within this snapshot.
    const starts = (source.starts ??= lineStarts(source.text));
    const line = lineOf(starts, span.start);
    const column = span.start - starts[line - 1]! + 1;
    return { available: true, label: `${path}:${line}:${column}` };
  };
}
