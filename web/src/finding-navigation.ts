// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import { snapshotSources } from "../../src/reporting/snapshot-source";
import type { EditorOffsets } from "../../src/studio/editor-offsets";
import type { SourceRange } from "./run-navigation";

export function useFindingNavigation(
  report: Report | null | undefined,
  path: string,
  value: string,
  offsets: EditorOffsets,
  range: SourceRange | null,
  setRange: (range: SourceRange) => void,
) {
  const rows = useMemo(() => {
    if (!report || !value) return;
    const source = snapshotSources(report.snapshot.files);
    // A missing or duplicated path has no reliable source locations.
    if (source({ file: path, start: 0, end: 0 })?.text !== value) return;
    return report.diagnostics
      .filter(({ span }) => span.file === path && source(span))
      .sort((a, b) => a.span.start - b.span.start);
  }, [report, path, value]);

  if (!rows?.length) return;
  const index = range?.finding;
  const row = index === undefined ? undefined : rows[index];
  // A new report can arrive while a finding is selected.
  const selected =
    row && row.span.start === range?.start && row.span.end === range.end
      ? row
      : undefined;
  const move = (position: number, backwards: boolean) => {
    // Step through findings sharing a position in report order. Moving
    // the caret elsewhere restarts the search from that position.
    let next: number;
    if (
      index !== undefined &&
      selected &&
      offsets.editor(selected.span.start) === position
    ) {
      next = (index + (backwards ? -1 : 1) + rows.length) % rows.length;
    } else {
      const at = offsets.source(position);
      next = backwards
        ? rows.findLastIndex(({ span }) => span.start <= at)
        : rows.findIndex(({ span }) => span.start >= at);
      if (next < 0) next = backwards ? rows.length - 1 : 0;
    }
    const { start, end } = rows[next]!.span;
    setRange({ ...range, start, end, focus: true, finding: next });
  };
  return { move, selected, total: rows.length };
}
