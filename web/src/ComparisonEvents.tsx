// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import { AnalysisList } from "./AnalysisList";
import { eventCounts, type EventRow } from "./recorded-events";
import { reportEvents } from "./report-checks";
import type { useComparisonSettings } from "./useAnalysisSelection";

type EventPair = { name: string; previous?: EventRow; current?: EventRow };
type Events = NonNullable<ReturnType<typeof reportEvents>>;

// A failed requirement (null) differs from an event that wasn't required.
function requiredLength(events: Events, row: EventRow) {
  const required = events.required;
  if (required?.row === row) return required.path?.length ?? null;
}

function differs(
  pair: EventPair,
  { current, previous }: NonNullable<ReturnType<typeof compareEvents>>,
) {
  const a = pair.current;
  const b = pair.previous;
  return (
    !a ||
    !b ||
    a.enabledStates !== b.enabledStates ||
    a.transitionsTaken !== b.transitionsTaken ||
    requiredLength(current, a) !== requiredLength(previous, b)
  );
}

function compareEvents(current: Report, previous: Report) {
  if (current.session.entry !== previous.session.entry) return;
  const a = reportEvents(current);
  const b = reportEvents(previous);
  if (!a || !b) return;
  const pairs = new Map<string, EventPair>();
  for (const [side, events] of [
    ["current", a],
    ["previous", b],
  ] as const) {
    for (const row of events.rows) {
      const pair: EventPair = pairs.get(row.name) ?? { name: row.name };
      // Duplicate names in an import would make the pairing ambiguous.
      if (pair[side]) return;
      pair[side] = row;
      pairs.set(row.name, pair);
    }
  }
  return { current: a, previous: b, rows: [...pairs.values()] };
}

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
  // Sample executions and verified transitions count different things.
  const comparable =
    comparison && comparison.current.sampled === comparison.previous.sampled;
  const differencesOnly = comparable && eventDifferences;
  const rows = useMemo(() => {
    if (!comparison || (!needle && !differencesOnly)) return comparison?.rows;
    return comparison.rows.filter(
      (pair) =>
        (!needle || pair.name.toLowerCase().includes(needle)) &&
        (!differencesOnly || differs(pair, comparison)),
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
