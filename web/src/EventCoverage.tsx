// SPDX-License-Identifier: MIT
import { useMemo, useState, type ReactNode } from "react";
import type { ExploreResult } from "../../src/behaviour/explore";
import type { AnalysisResult } from "../../src/reporting/report";
import { useAnalysisPage } from "./AnalysisList";
import { isSpan } from "./api";
import { object } from "./app-helpers";
import { useChanged } from "./useChanged";
import type { SourceLink } from "./useSnapshotLocation";

type EventRow = NonNullable<ExploreResult["sampledEvents"]>[number] & {
  enabledStates?: number;
  shortestPath?: unknown;
};
const pageSize = 10;

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Only one event can be required. Keep the counts usable even if the
// optional path in an imported report is ambiguous or inconsistent.
function requiredEvent(row: EventRow) {
  const path = row.shortestPath;
  if (path === null && row.transitionsTaken === 0) return { row, path };
  if (
    row.transitionsTaken !== 0 &&
    Array.isArray(path) &&
    path.length &&
    path.every(
      (step): step is string => typeof step === "string" && !!step.trim(),
    )
  )
    return { row, path };
}

// Imported reports have an open-ended witness. Never present a partial list
// as complete coverage if any of its rows is malformed.
function recordedEvents(result: AnalysisResult) {
  const witness = result.witnessOrDerivation;
  const sampled = result.method === "simulation" && result.exhaustive === false;
  const verified =
    result.method === "finite_model_check" && result.exhaustive === true;
  if (
    (!sampled && !verified) ||
    result.analysisKind !== "behaviour" ||
    !result.propertyId.endsWith("/state-domains") ||
    result.completion !== "complete" ||
    !object(witness)
  )
    return;
  const rows: unknown = sampled ? witness.sampledEvents : witness.eventCoverage;
  if (!Array.isArray(rows) || !rows.length) return;
  let missing = 0;
  let executions = 0;
  let targets = 0;
  let target;
  for (const row of rows) {
    if (
      !object(row) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      !isSpan(row.span) ||
      !count(row.transitionsTaken)
    )
      return;
    if (row.transitionsTaken === 0) missing++;
    if (sampled) {
      if (row.enabledStates !== undefined || row.shortestPath !== undefined)
        return;
      executions += row.transitionsTaken;
      continue;
    }
    if (
      !count(row.enabledStates) ||
      row.transitionsTaken < row.enabledStates ||
      (row.enabledStates === 0) !== (row.transitionsTaken === 0)
    )
      return;
    if (row.shortestPath !== undefined) {
      targets++;
      target = row as EventRow;
    }
  }
  // Stuttering and generated clock ticks can leave some steps unaccounted for.
  if (
    sampled &&
    (!count(result.measurements.transitionsTaken) ||
      executions > result.measurements.transitionsTaken)
  )
    return;
  const required = targets === 1 && target ? requiredEvent(target) : undefined;
  return { rows: rows as EventRow[], sampled, missing, required };
}

export function EventCoverage({
  result,
  sourceLink,
  onVerifyEvent,
  relatedSource,
}: {
  result: AnalysisResult;
  sourceLink: SourceLink;
  onVerifyEvent: ((name: string) => void) | undefined;
  relatedSource: ReactNode;
}) {
  const coverage = useMemo(() => recordedEvents(result), [result]);
  const [open, setOpen] = useState(false);
  if (!coverage) return relatedSource;
  const { rows, sampled, missing, required } = coverage;
  return (
    <>
      {required ? (
        <>
          {required.path ? (
            <p>
              <strong>Required event</strong> · <code>{required.row.name}</code>{" "}
              · Reached
            </p>
          ) : (
            <p className="coverage-failure">
              <strong>Coverage failed.</strong> Required event{" "}
              <code>{required.row.name}</code> was never enabled in any
              reachable state.
            </p>
          )}
          {sourceLink(required.row.span, "Open required event")}
        </>
      ) : (
        relatedSource
      )}
      {required?.path && <ShortestPath steps={required.path} />}
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          {sampled ? "Sampled events" : "Event coverage"} · {rows.length}{" "}
          {rows.length === 1 ? "event" : "events"} · {missing}{" "}
          {sampled ? "unobserved" : "never enabled"}
        </summary>
        {open && (
          <EventList
            rows={rows}
            missing={missing}
            sampled={sampled}
            sourceLink={sourceLink}
            onVerifyEvent={onVerifyEvent}
          />
        )}
      </details>
    </>
  );
}

function ShortestPath({ steps }: { steps: string[] }) {
  const { page, pager, start } = useAnalysisPage({
    rows: steps,
    label: "Shortest path pages",
    pageSize,
  });
  return (
    <details className="evidence-items">
      <summary>
        Shortest path · {steps.length} {steps.length === 1 ? "step" : "steps"}
      </summary>
      {pager}
      <ol start={start + 1}>
        {page.map((step, i) => (
          <li key={start + i}>
            <code>{step}</code>
          </li>
        ))}
      </ol>
    </details>
  );
}

function EventList({
  rows,
  missing,
  sampled,
  sourceLink,
  onVerifyEvent,
}: {
  rows: EventRow[];
  missing: number;
  sampled: boolean;
  sourceLink: SourceLink;
  onVerifyEvent: ((name: string) => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  if (useChanged([rows])) {
    setQuery("");
    setOnlyMissing(false);
  }
  const needle = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      !needle && !onlyMissing
        ? rows
        : rows.filter(
            (row) =>
              (!onlyMissing || !row.transitionsTaken) &&
              row.name.toLowerCase().includes(needle),
          ),
    [rows, needle, onlyMissing],
  );
  const { page, pager, start } = useAnalysisPage({
    rows: matches,
    label: sampled ? "Sampled event pages" : "Event coverage pages",
    pageSize,
  });
  return (
    <div className="evidence-items">
      <p>
        {sampled
          ? "Counts include all sampled runs and event bindings. An unobserved event may still be reachable."
          : "Counts cover the reachable states of this verified model. Transitions include self-loops and separate event bindings."}
      </p>
      {rows.length > pageSize && (
        <input
          className="search"
          type="search"
          aria-label="Search events"
          placeholder="Search events…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {missing > 0 && missing < rows.length && (
        <label>
          <input
            type="checkbox"
            checked={onlyMissing}
            onChange={(e) => setOnlyMissing(e.target.checked)}
          />{" "}
          {sampled ? "Unobserved only" : "Never enabled only"}
        </label>
      )}
      {pager}
      {!page.length && <p role="status">No matching events</p>}
      <ul>
        {page.map(({ name, enabledStates, transitionsTaken, span }, i) => (
          <li key={start + i}>
            <strong>{name}</strong> ·{" "}
            {eventCounts(enabledStates, transitionsTaken)}
            <br />
            {sourceLink(span, `Open event ${name}`)}
            {onVerifyEvent && (
              <>
                <br />
                <button
                  className="text-link"
                  aria-label={`Verify event ${name}`}
                  onClick={() => onVerifyEvent(name)}
                >
                  Verify event
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function eventCounts(states: number | undefined, transitions: number) {
  if (states === undefined)
    return transitions
      ? `${transitions} ${transitions === 1 ? "execution" : "executions"}`
      : "Unobserved";
  const enabled = states
    ? `Enabled in ${states} ${states === 1 ? "state" : "states"}`
    : "Never enabled";
  return `${enabled} · ${transitions} ${transitions === 1 ? "transition" : "transitions"}`;
}
