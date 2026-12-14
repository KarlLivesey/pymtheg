// SPDX-License-Identifier: MIT
import { useMemo, useRef, useState } from "react";
import { traceValues } from "../../src/reporting/trace";
import { useAnalysisPage } from "./AnalysisList";
import { object } from "./app-helpers";
import { displayValue } from "./display";

const pageSize = 25;

export function TraceValues({
  previous,
  current,
}: {
  previous: unknown;
  current: unknown;
}) {
  const prior = object(previous) ? previous : null;
  const [query, setQuery] = useState("");
  const [onlyChanges, setOnlyChanges] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const all = useMemo(
    () =>
      object(current) ? Array.from(traceValues(prior ?? {}, current)) : [],
    [prior, current],
  );
  const needle = query.trim().toLowerCase();
  const { matches, changes, firstChange } = useMemo(() => {
    const matches = needle
      ? all.filter((row) => row.name.toLowerCase().includes(needle))
      : all;
    const changes = prior ? matches.filter((row) => row.changed) : [];
    return {
      matches,
      changes,
      firstChange: changes[0] ? matches.indexOf(changes[0]) : 0,
    };
  }, [all, needle, prior]);
  const filtered = prior !== null && onlyChanges;
  const { page, pager } = useAnalysisPage({
    label: "Trace state values",
    rows: filtered ? changes : matches,
    initialRow: filtered ? 0 : firstChange,
    pageSize,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });
  if (!object(current)) return <p>State values unavailable.</p>;
  return (
    <div ref={list}>
      {(all.length > pageSize || query.length > 0) && (
        <input
          className="search"
          type="search"
          aria-label="Filter state names"
          placeholder="Filter state names…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {prior && (
        <label className="compare-toggle">
          <input
            type="checkbox"
            checked={onlyChanges}
            onChange={(event) => setOnlyChanges(event.target.checked)}
          />
          Show changes only ({changes.length})
        </label>
      )}
      {pager}
      {needle && !matches.length ? (
        <p role="status">No matching state names at this step.</p>
      ) : filtered && !page.length ? (
        <p role="status">
          {needle
            ? "No matching state values changed at this step."
            : "No state values changed at this step."}
        </p>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>State</th>
              <th>Previous</th>
              <th>Current</th>
            </tr>
          </thead>
          <tbody>
            {page.map(({ name, before, after, changed }) => {
              const label =
                !prior || !changed
                  ? null
                  : before === undefined
                    ? "Added"
                    : after === undefined
                      ? "Removed"
                      : "Changed";
              return (
                <tr key={name} className={label ? "changed" : ""}>
                  <th scope="row">
                    {name}
                    {label && <small>{label}</small>}
                  </th>
                  <td>{before === undefined ? "—" : displayValue(before)}</td>
                  <td>{after === undefined ? "—" : displayValue(after)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
