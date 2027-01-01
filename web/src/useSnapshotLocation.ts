// SPDX-License-Identifier: MIT
import { useCallback, useMemo, type ReactNode } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { textPage } from "../../src/shared/text-pages";
import {
  snapshotPosition,
  snapshotSources,
} from "../../src/reporting/snapshot-source";
import { absolutePath, relativePath } from "./app-helpers";

export type SourceLink = (
  span: Span,
  action: string,
  preview?: "excerpt",
) => ReactNode;

export function snapshotSource(
  root: string | undefined,
  files: Report["snapshot"]["files"] | undefined,
) {
  const sourceAt = snapshotSources(files ?? []);
  return (span: Span) =>
    absolutePath(root, relativePath(root, span.file)) === span.file
      ? sourceAt(span)
      : undefined;
}

export function useSnapshotLocation(
  root: string | undefined,
  report: Report | null | undefined,
) {
  const files = report?.snapshot.files;
  const sourceAt = useMemo(() => snapshotSource(root, files), [root, files]);
  return useCallback(
    (span: Span, preview?: "excerpt") => {
      const path = relativePath(root, span.file);
      const position = snapshotPosition(sourceAt, span);
      if (!position)
        return { available: false, label: `${path} · offset ${span.start}` };
      const text = preview ? sourceAt(span)?.text : undefined;
      const page = text && textPage(text.slice(span.start, span.end), 0, 240);
      return {
        available: true,
        path,
        line: position.line,
        label: `${path}:${position.line}:${position.column}`,
        excerpt: page
          ? page.text + (page.nextOffset === null ? "" : "…")
          : undefined,
      };
    },
    [root, sourceAt],
  );
}
