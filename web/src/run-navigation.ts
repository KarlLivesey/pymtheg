// SPDX-License-Identifier: MIT
import { useRef, useState, type SetStateAction } from "react";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { isUnfinished, runToShow } from "../../src/studio/state";
import type { AnalysisSelection } from "./useAnalysisSelection";

// Replies still add to History. Only the latest submission can change the
// selection, and choosing a run directly takes precedence over pending replies.
export function useRunSelection() {
  const [selectedRun, select] = useState("");
  const generation = useRef(0);
  return {
    selectedRun,
    setSelectedRun: (id: SetStateAction<string>) => {
      generation.current++;
      select(id);
    },
    beginRun: () => {
      const request = ++generation.current;
      return () => generation.current === request;
    },
  };
}

/** The chosen run, and the one that is looked at: until the chosen one has
 * ended the last of the same file, and that one still while its own text is
 * open. Nothing goes from under the eyes of whoever reads it. */
export function useShownRun(
  runs: StudioRun[],
  selectedRun: string,
  /** The text of a run is open, not one's own. */
  isInspected: boolean,
) {
  const chosen = runs.find((r) => r.id === selectedRun) ?? runs[0] ?? null;
  const [last, setLast] = useState<StudioRun | null>(null);
  const [awaited, setAwaited] = useState<string>();
  // Looked at when `instead` ended.
  const [held, setHeld] = useState<{ run: StudioRun; instead: string }>();
  const isGoing =
    isUnfinished(chosen) && !(isInspected && chosen?.status === "superseded");
  if (chosen && !isGoing && chosen !== last) {
    setLast(chosen);
    if (last && isInspected && awaited === chosen.id)
      setHeld({ run: last, instead: chosen.id });
  }
  const isHeld = isInspected && !!held && held.instead === chosen?.id;
  if (held && !isHeld) setHeld(undefined);
  const current = isHeld
    ? held.run
    : isGoing
      ? runToShow(chosen, last)
      : chosen;
  const isBefore = isGoing && current !== chosen;
  const waitsFor = isBefore ? chosen?.id : undefined;
  if (waitsFor !== awaited) setAwaited(waitsFor);
  return { chosen, current, isBefore };
}

type RunView = { runId: string; file: string; frozen: boolean };

export type InspectComparison = (
  run: StudioRun,
  target: Span | { traceProperty: string },
) => void;

// Leaving the inspected snapshot discards the return path.
// Keep only IDs so inspecting a snapshot cannot retain evicted reports.
export type SourceRange = {
  start: number;
  end: number;
  focus?: boolean;
  /** The text goes along with the list, which keeps the focus. */
  isAlong?: boolean;
  /** The finding that is gone to, by its own span in the report. */
  finding?: Span;
  comparison?: {
    inspected: string;
    baseline: string;
    origin: RunView;
    source: string | undefined;
  };
};

export function runNavigation(
  runs: StudioRun[],
  view: RunView,
  range: SourceRange | null,
  selection: AnalysisSelection,
  relative: (path: string) => string,
  show: (view: RunView, range: SourceRange | null) => void,
) {
  function onHistoryInspect(run: StudioRun, source?: string) {
    const file = source === undefined ? run.request.file : relative(source);
    show(
      { runId: run.id, file, frozen: true },
      source === undefined ? null : { start: 0, end: 0 },
    );
  }

  const onCompareInspect: InspectComparison = (run, target) => {
    const span = "file" in target ? target : null;
    show(
      {
        runId: run.id,
        file: span ? relative(span.file) : run.request.file,
        frozen: true,
      },
      {
        start: span?.start ?? 0,
        end: span?.end ?? 0,
        comparison: {
          inspected: run.id,
          baseline: selection.baseline,
          origin: view,
          source: selection.contentRef.current?.querySelector<HTMLElement>(
            "[data-comparison-source]:focus",
          )?.dataset.comparisonSource,
        },
      },
    );
    if ("file" in target) selection.setTab("findings");
    else selection.openTrace(target.traceProperty, run.id);
  };

  const comparison = range?.comparison;
  const retained = (id: string) => runs.some((r) => r.id === id && r.report);
  const backToComparison =
    comparison &&
    selection.tab !== "compare" &&
    view.frozen &&
    view.runId === comparison.inspected &&
    selection.baseline === comparison.baseline &&
    retained(comparison.origin.runId) &&
    retained(comparison.baseline)
      ? () => {
          show(comparison.origin, null);
          selection.compareWith(comparison.baseline, comparison.source);
        }
      : undefined;
  // Keep analysis links in the inspected snapshot even when its text
  // matches the editable buffer. Back still returns to the original row.
  const onSnapshotJump =
    comparison && backToComparison
      ? (span: Span, isAlong = false) =>
          show(
            { ...view, file: relative(span.file) },
            {
              start: span.start,
              end: span.end,
              finding: span,
              comparison,
              isAlong,
            },
          )
      : undefined;
  return {
    onHistoryInspect,
    onCompareInspect,
    backToComparison,
    onSnapshotJump,
  };
}
