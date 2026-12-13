// SPDX-License-Identifier: MIT
import { useMemo, type ReactNode } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import {
  snapshotPosition,
  snapshotSources,
} from "../../src/reporting/snapshot-source";
import { absolutePath, relativePath } from "./app-helpers";

export type SourceLink = (span: Span, action: string) => ReactNode;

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
  return (span: Span) => {
    const path = relativePath(root, span.file);
    const position = snapshotPosition(sourceAt, span);
    if (!position)
      return { available: false, label: `${path} · offset ${span.start}` };
    return {
      available: true,
      label: `${path}:${position.line}:${position.column}`,
    };
  };
}
