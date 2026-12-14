// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import { AnalysisList } from "./AnalysisList";
import {
  compareEvents,
  eventDiffers,
  type Events,
} from "../../src/reporting/event-comparison";
import {
  eventCounts,
  type EventRow,
} from "../../src/reporting/recorded-events";
import type { useComparisonSettings } from "./useAnalysisSelection";

export function ComparisonEvents({
  current,
  previous,
  settings,
}: {
  current: Report;
  previous: Report;
  settings: ReturnType<typeof useComparisonSettings>;
}) {
  const comparison = useMemo(
    () => compareEvents(current, previous),
    [current, previous],
  );
  const { eventQuery, setEventQuery, eventDifferences, setEventDifferences } =
    settings;
  const needle = eventQuery.trim().toLowerCase();
  const comparable = comparison?.comparable;
  const differencesOnly = comparable && eventDifferences;
  const rows = useMemo(() => {
    if (!comparison || (!needle && !differencesOnly)) return comparison?.rows;
    return comparison.rows.filter(
      (pair) =>
        (!needle || pair.name.toLowerCase().includes(needle)) &&
        (!differencesOnly || eventDiffers(pair, comparison)),
    );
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
            <div className="compare-progress">
              <EventResult
                label="Previous"
                events={comparison.previous}
                row={pair.previous}
              />
              <EventResult
                label="Current"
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

function EventResult({
  label,
  events,
  row,
}: {
  label: string;
  events: Events;
  row: EventRow | undefined;
}) {
  const required = events.required;
  return (
    <div>
      <strong>{label}</strong> · {events.sampled ? "Simulate" : "Verify"}
      <p>
        {row
          ? eventCounts(row.enabledStates, row.transitionsTaken)
          : "No count recorded"}
      </p>
      {required && required.row === row && (
        <p>
          Required event ·{" "}
          {required.path
            ? `Shortest path · ${required.path.length} ${required.path.length === 1 ? "step" : "steps"}`
            : "Coverage failed"}
        </p>
      )}
    </div>
  );
}
