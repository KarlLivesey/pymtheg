// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import { snapshotSources } from "../../src/reporting/snapshot-source";
import { sourceOffsets } from "../../src/studio/editor-offsets";
import type { SourceRange } from "./run-navigation";

export function useFindingNavigation(
  report: Report | null | undefined,
  path: string,
  value: string,
  range: SourceRange | null,
  setRange: (range: SourceRange) => void,
) {
  const file = useMemo(() => {
    if (!report || !value) return;
    const source = snapshotSources(report.snapshot.files);
    // A missing or duplicated path has no reliable source locations.
    if (source({ file: path, start: 0, end: 0 })?.text !== value) return;
    const rows = report.diagnostics
      .filter(({ span }) => span.file === path && source(span))
      .sort((a, b) => a.span.start - b.span.start);
    if (rows.length) return { rows, offset: sourceOffsets(value) };
  }, [report, path, value]);

  if (!file) return;
  const { rows, offset } = file;
  const index = range?.finding;
  const selected = index === undefined ? undefined : rows[index];
  function move(position: number, backwards: boolean) {
    const at = offset(position);
    // Step through findings sharing a position in report order. Moving
    // the caret elsewhere restarts the search from that position.
    let next: number;
    if (index !== undefined && selected?.span.start === at) {
      next = (index + (backwards ? -1 : 1) + rows.length) % rows.length;
    } else {
      next = backwards
        ? rows.findLastIndex(({ span }) => span.start <= at)
        : rows.findIndex(({ span }) => span.start >= at);
      if (next < 0) next = backwards ? rows.length - 1 : 0;
    }
    const { start, end } = rows[next]!.span;
    setRange({ ...range, start, end, focus: true, finding: next });
  }
  return { move, selected, total: rows.length };
}
