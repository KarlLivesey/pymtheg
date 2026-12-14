// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";
import type { ExploreResult } from "../../src/behaviour/explore";
import type { AnalysisResult } from "../../src/reporting/report";
import { useAnalysisPage } from "./AnalysisList";
import { isSpan } from "./api";
import { object } from "./app-helpers";
import { useChanged } from "./useChanged";
import type { SourceLink } from "./useSnapshotLocation";

type Events = NonNullable<ExploreResult["eventCoverage"]>;
const pageSize = 10;

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Imported reports have an open-ended witness. Never present a partial list
// as complete coverage if any of its rows is malformed.
function recordedEvents(result: AnalysisResult) {
  const witness = result.witnessOrDerivation;
  if (
    result.method !== "finite_model_check" ||
    !result.propertyId.endsWith("/state-domains") ||
    result.completion !== "complete" ||
    !result.exhaustive ||
    !object(witness)
  )
    return;
  const rows: unknown = witness.eventCoverage;
  if (!Array.isArray(rows) || !rows.length) return;
  let never = 0;
  for (const row of rows) {
    if (
      !object(row) ||
      typeof row.name !== "string" ||
      !row.name ||
      !isSpan(row.span) ||
      !count(row.enabledStates) ||
      !count(row.transitionsTaken) ||
      row.transitionsTaken < row.enabledStates ||
      (row.enabledStates === 0) !== (row.transitionsTaken === 0)
    )
      return;
    if (row.enabledStates === 0) never++;
  }
  return { rows: rows as Events, never };
}

export function EventCoverage({
  result,
  sourceLink,
}: {
  result: AnalysisResult;
  sourceLink: SourceLink;
}) {
  const coverage = useMemo(() => recordedEvents(result), [result]);
  const [open, setOpen] = useState(false);
  if (!coverage) return null;
  const { rows, never } = coverage;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Event coverage · {rows.length} {rows.length === 1 ? "event" : "events"}{" "}
        · {never} never enabled
      </summary>
      {open && <EventList rows={rows} never={never} sourceLink={sourceLink} />}
    </details>
  );
}

function EventList({
  rows,
  never,
  sourceLink,
}: {
  rows: Events;
  never: number;
  sourceLink: SourceLink;
}) {
  const [query, setQuery] = useState("");
  const [onlyNever, setOnlyNever] = useState(false);
  if (useChanged([rows])) {
    setQuery("");
    setOnlyNever(false);
  }
  const needle = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      !needle && !onlyNever
        ? rows
        : rows.filter(
            (row) =>
              (!onlyNever || !row.enabledStates) &&
              row.name.toLowerCase().includes(needle),
          ),
    [rows, needle, onlyNever],
  );
  const { page, pager, start } = useAnalysisPage({
    rows: matches,
    label: "Event coverage pages",
    pageSize,
  });
  return (
    <div className="evidence-items">
      <p>
        Counts cover the reachable states of this verified model. Transitions
        include self-loops and separate event bindings.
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
      {never > 0 && never < rows.length && (
        <label>
          <input
            type="checkbox"
            checked={onlyNever}
            onChange={(e) => setOnlyNever(e.target.checked)}
          />{" "}
          Never enabled only
        </label>
      )}
      {pager}
      {!page.length && <p role="status">No matching events</p>}
      <ul>
        {page.map(({ name, enabledStates, transitionsTaken, span }, i) => (
          <li key={start + i}>
            <strong>{name}</strong> ·{" "}
            {enabledStates
              ? `Enabled in ${enabledStates} ${enabledStates === 1 ? "state" : "states"}`
              : "Never enabled"}{" "}
            · {transitionsTaken}{" "}
            {transitionsTaken === 1 ? "transition" : "transitions"}
            <br />
            {sourceLink(span, `Open event ${name}`)}
          </li>
        ))}
      </ul>
    </div>
  );
}
