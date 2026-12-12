// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { lineOf, lineStarts } from "../../src/shared/lines";
import { absolutePath, relativePath } from "./app-helpers";

export function snapshotSource(
  root: string | undefined,
  files: Report["snapshot"]["files"] | undefined,
) {
  const sources = new Map<string, { text: string; starts?: number[] } | null>();
  for (const { file, text } of files ?? [])
    sources.set(file, sources.has(file) ? null : { text });
  return (span: Span) => {
    const source = sources.get(span.file);
    if (
      !source?.text ||
      absolutePath(root, relativePath(root, span.file)) !== span.file ||
      span.start < 0 ||
      span.end < span.start ||
      span.end > source.text.length
    )
      return undefined;
    return source;
  };
}

export function useSnapshotLocation(
  root: string | undefined,
  report: Report | null | undefined,
) {
  const files = report?.snapshot.files;
  const sourceAt = useMemo(() => snapshotSource(root, files), [root, files]);
  return (span: Span) => {
    const path = relativePath(root, span.file);
    const source = sourceAt(span);
    if (!source)
      return { available: false, label: `${path} · offset ${span.start}` };
    // Index only files reached by a displayed page, within this snapshot.
    const starts = (source.starts ??= lineStarts(source.text));
    const line = lineOf(starts, span.start);
    const column = span.start - starts[line - 1]! + 1;
    return { available: true, label: `${path}:${line}:${column}` };
  };
}
