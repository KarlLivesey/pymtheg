// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import { foldedOf, foundIn } from "../../src/reporting/finding-list";
import type { Report } from "../../src/reporting/report";
import { snapshotSources } from "../../src/reporting/snapshot-source";
import type { Finding } from "../../src/shared/finding";
import type { EditorOffsets } from "../../src/studio/editor-offsets";
import type { SourceRange } from "./run-navigation";

const isFault = ({ severity }: Finding) => severity === "error";

// At a shared start, enter the group at its first finding going forward
// or its last going backward. Wrap if the caret is past that end.
function findingFromCaret(rows: Finding[], at: number, backwards: boolean) {
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const start = rows[mid]!.span.start;
    if (backwards ? start <= at : start < at) low = mid + 1;
    else high = mid;
  }
  if (backwards) return low === 0 ? rows.length - 1 : low - 1;
  return low === rows.length ? 0 : low;
}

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
    const isFolded = foldedOf(report);
    return (
      (foundIn(report, path) ?? [])
        .filter((one) => !isFolded(one) && source(one.span))
        // What is to put right first, then what is worth a look.
        .sort(
          (a, b) => +isFault(b) - +isFault(a) || a.span.start - b.span.start,
        )
    );
  }, [report, path, value]);

  const target = range?.finding;
  const index = useMemo(() => {
    if (!target || !rows?.length) return;
    // Several findings or related links can point to identical text.
    // Only the original span from this report identifies the clicked row.
    const at = rows.findIndex(({ span }) => span === target);
    return at < 0 ? undefined : at;
  }, [rows, target]);
  if (!rows) return;
  const row = index === undefined ? undefined : rows[index];
  // A new report can arrive while a finding is selected.
  const selected =
    row && row.span.start === range?.start && row.span.end === range.end
      ? row
      : undefined;
  const move = (position: number, backwards: boolean, line: number) => {
    // Step through findings sharing a position in report order. Moving
    // the caret elsewhere restarts the search from there: going on, from the
    // start of its line, so that what was just typed comes first.
    let next: number;
    if (
      index !== undefined &&
      selected &&
      offsets.editor(selected.span.start) === position
    ) {
      next = (index + (backwards ? -1 : 1) + rows.length) % rows.length;
    } else {
      // While anything is to put right, one comes to that.
      const faults = rows.filter(isFault);
      next = findingFromCaret(
        faults.length ? faults : rows,
        offsets.source(backwards ? position : line),
        backwards,
      );
    }
    const { span } = rows[next]!;
    setRange({
      ...range,
      start: span.start,
      end: span.end,
      focus: true,
      isAlong: false,
      finding: span,
    });
  };
  return { rows, move, selected, index, total: rows.length };
}
