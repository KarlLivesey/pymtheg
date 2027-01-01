// SPDX-License-Identifier: MIT
import { useRef, useState, type SetStateAction } from "react";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import {
  chosenRun,
  isUnfinished,
  leftNothing,
  runToShow,
  type RunChoice,
} from "../../src/studio/state";
import type { AnalysisSelection } from "./useAnalysisSelection";
import type { DesignsSides } from "./useDesignsSides";

// Replies still add to History. Only the latest submission can change the
// selection, and choosing a run directly takes precedence over pending replies.
export function useRunSelection() {
  const [choice, select] = useState<RunChoice>({ run: "" });
  const generation = useRef(0);
  return {
    choice,
    /** Chosen by nobody: a reply that is awaited still changes it. */
    keepRun: (run: string) => select(({ of }) => ({ run, of, isPicked: true })),
    /** This file is opened or checked: what is shown has to be of it. */
    showResultOf: (file: string) => select(({ run }) => ({ run, of: file })),
    setSelectedRun: (id: SetStateAction<string>) => {
      generation.current++;
      select(({ run, of }) => ({
        run: typeof id === "function" ? id(run) : id,
        of,
        isPicked: true,
      }));
    },
    beginRun: () => {
      const request = ++generation.current;
      return () => generation.current === request;
    },
  };
}

/** The chosen run, and the one that is looked at: until the chosen one has
 * ended, the last of the same file. If the text of that one is open then, it
 * is chosen itself until one goes back to one's own: nothing goes from under
 * the eyes of whoever reads it. */
export function useShownRun(
  runs: StudioRun[],
  { choice, keepRun }: ReturnType<typeof useRunSelection>,
  /** The text of a run is open, not one's own. */
  isInspected: boolean,
) {
  const chosen = chosenRun(runs, choice);
  const [last, setLast] = useState<StudioRun | null>(null);
  const [awaited, setAwaited] = useState<string>();
  const [held, setHeld] = useState<{ run: string; newer: string }>();
  const isGoing =
    isUnfinished(chosen) && !(isInspected && chosen?.status === "superseded");
  const isNone = isGoing || leftNothing(chosen);
  const current = isNone ? runToShow(chosen, last, runs) : chosen;
  const isBefore = current !== chosen;
  const waitsFor = isBefore ? chosen?.id : undefined;
  if (waitsFor !== awaited) setAwaited(waitsFor);
  if (chosen && !isNone && chosen !== last) {
    setLast(chosen);
    if (last && isInspected && awaited === chosen.id) {
      setHeld({ run: last.id, newer: chosen.id });
      keepRun(last.id);
    }
  }
  const isHeld = isInspected && held?.run === choice.run;
  if (held && !isHeld) {
    setHeld(undefined);
    if (held.run === choice.run) keepRun(held.newer);
  }
  return { chosen, current, isBefore, isHeld };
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
  ask: DesignsSides["ask"],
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
    // To a line of the text, with its findings beside or behind it.
    if (span) ask({ behind: { view: "findings" } });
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
    if (!("file" in target)) selection.openTrace(target.traceProperty, run.id);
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
