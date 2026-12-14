// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { useSnapshotLocation } from "./useSnapshotLocation";
import { AnalysisList } from "./AnalysisList";
import { ShortestPath } from "./EventCoverage";
import {
  compareEvents,
  eventDiffers,
  type Events,
} from "../../src/reporting/event-comparison";
import {
  eventCounts,
  type EventRow,
} from "../../src/reporting/recorded-events";
import type {
  ComparisonPath,
  useComparisonSettings,
} from "./useAnalysisSelection";

type Inspect = (run: StudioRun, span: Span) => void;

type Comparison = NonNullable<ReturnType<typeof compareEvents>>;

// Inspecting source unmounts Compare. Keep only the last ordered pair of
// immutable reports and let eviction of either report release its rows.
let recent = new WeakMap<Report, WeakMap<Report, Comparison | null>>();
const differences = new WeakMap<Comparison, Comparison["rows"]>();

function comparisonFor(current: Report, previous: Report) {
  const known = recent.get(current)?.get(previous);
  if (known !== undefined) return known;
  const comparison = compareEvents(current, previous) ?? null;
  recent = new WeakMap([[current, new WeakMap([[previous, comparison]])]]);
  return comparison;
}

function changedRows(comparison: Comparison) {
  const known = differences.get(comparison);
  if (known) return known;
  const rows = comparison.rows.filter((pair) => eventDiffers(pair, comparison));
  differences.set(comparison, rows);
  return rows;
}

export function ComparisonEvents({
  root,
  current,
  previous,
  settings,
  onInspect,
}: {
  root: string | undefined;
  current: StudioRun;
  previous: StudioRun;
  onInspect: Inspect;
  settings: ReturnType<typeof useComparisonSettings>;
}) {
  const a = current.report;
  const b = previous.report;
  const comparison = useMemo(
    () => (a && b ? comparisonFor(a, b) : null),
    [a, b],
  );
  const locateCurrent = useSnapshotLocation(root, comparison ? a : null);
  const locatePrevious = useSnapshotLocation(root, comparison ? b : null);
  const { eventQuery, setEventQuery, eventDifferences, setEventDifferences } =
    settings;
  const needle = eventQuery.trim().toLowerCase();
  const comparable = comparison?.comparable;
  const differencesOnly = comparable && eventDifferences;
  const rows = useMemo(() => {
    if (!comparison) return;
    const events = differencesOnly ? changedRows(comparison) : comparison.rows;
    return needle
      ? events.filter((pair) => pair.name.toLowerCase().includes(needle))
      : events;
  }, [comparison, needle, differencesOnly]);
  if (!comparison || !rows) return null;
  return (
    <section aria-label="Event comparison">
      <h3>Event comparison</h3>
      {(comparison.current.sampled || comparison.previous.sampled) && (
        <p>
          Simulate counts executions across samples. An unobserved event may
          still be reachable.
        </p>
      )}
      {comparison.rows.length > 10 && (
        <input
          className="search"
          type="search"
          aria-label="Search compared events"
          placeholder="Search events…"
          value={eventQuery}
          onChange={(event) => setEventQuery(event.target.value)}
        />
      )}
      {comparable && (
        <label className="compare-toggle">
          <input
            type="checkbox"
            checked={eventDifferences}
            onChange={(event) => setEventDifferences(event.target.checked)}
          />
          Show event differences only
        </label>
      )}
      {!rows.length && (
        <p role="status">
          {differencesOnly && !needle
            ? "No event differences"
            : "No matching events"}
        </p>
      )}
      <AnalysisList
        label="Event comparison pages"
        rows={rows}
        {...settings.paging("events")}
      >
        {(pair) => (
          <article className="comparison-cost" key={pair.name}>
            <h4>{pair.name}</h4>
            {pair.pathDifference && (
              <PathDifference {...pair.pathDifference} settings={settings} />
            )}
            <div className="compare-progress">
              <EventResult
                key={previous.id}
                label="Previous"
                path={settings.previousPath}
                locate={locatePrevious}
                onOpen={(span) => onInspect(previous, span)}
                events={comparison.previous}
                row={pair.previous}
              />
              <EventResult
                key={current.id}
                label="Current"
                path={settings.currentPath}
                locate={locateCurrent}
                onOpen={(span) => onInspect(current, span)}
                events={comparison.current}
                row={pair.current}
              />
            </div>
          </article>
        )}
      </AnalysisList>
    </section>
  );
}

function PathDifference({
  index,
  previous,
  current,
  settings,
}: {
  index: number;
  previous: string[];
  current: string[];
  settings: ReturnType<typeof useComparisonSettings>;
}) {
  return (
    <p>
      <button
        className="text-link"
        onClick={() => {
          settings.previousPath.showStep(Math.min(index, previous.length - 1));
          settings.currentPath.showStep(Math.min(index, current.length - 1));
        }}
      >
        Show first path difference at step {index + 1}
      </button>{" "}
      · Previous <code>{previous[index] ?? "Path ended"}</code> · Current{" "}
      <code>{current[index] ?? "Path ended"}</code>
    </p>
  );
}

function EventResult({
  label,
  path,
  locate,
  onOpen,
  events,
  row,
}: {
  label: string;
  path: ComparisonPath;
  locate: ReturnType<typeof useSnapshotLocation>;
  onOpen: (span: Span) => void;
  events: Events;
  row: EventRow | undefined;
}) {
  const required = events.required;
  const location = row && row.span.start < row.span.end && locate(row.span);
  return (
    <div>
      <strong>{label}</strong> · {events.sampled ? "Simulate" : "Verify"}
      <p>
        {row
          ? eventCounts(row.enabledStates, row.transitionsTaken)
          : "No count recorded"}
      </p>
      {required &&
        required.row === row &&
        (required.path ? (
          <ShortestPath
            steps={required.path}
            spanAt={required.spanAt}
            source={{ locate, onOpen }}
            side={label}
            path={path}
          />
        ) : (
          <p>Required event · Coverage failed</p>
        ))}
      {row && location && location.available && (
        <button
          className="text-link"
          data-comparison-source={`event:${label}:${row.name}`}
          aria-label={`${label} source for ${row.name} · ${location.label}`}
          onClick={() => onOpen(row.span)}
        >
          {label} source ↗
        </button>
      )}
    </div>
  );
}
