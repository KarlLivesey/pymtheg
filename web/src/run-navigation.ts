// SPDX-License-Identifier: MIT
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import type { AnalysisSelection } from "./useAnalysisSelection";

type RunView = { runId: string; file: string; frozen: boolean };

// Choosing a different range or History card also discards the return path.
// Keep only IDs so inspecting a snapshot cannot retain evicted reports.
export type SourceRange = {
  start: number;
  end: number;
  focus?: boolean;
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

  function onCompareInspect(run: StudioRun, span: Span) {
    show(
      { runId: run.id, file: relative(span.file), frozen: true },
      {
        start: span.start,
        end: span.end,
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
    selection.setTab("findings");
  }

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
  return { onHistoryInspect, onCompareInspect, backToComparison };
}
