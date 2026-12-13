// SPDX-License-Identifier: MIT
import { useMemo, useRef, useState } from "react";
import { traceValues } from "../../src/reporting/trace";
import { useAnalysisPage } from "./AnalysisList";
import { object } from "./app-helpers";
import { displayValue } from "./display";

export function TraceValues({
  previous,
  current,
}: {
  previous: unknown;
  current: unknown;
}) {
  const prior = object(previous) ? previous : null;
  const [onlyChanges, setOnlyChanges] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const { all, changes, firstChange } = useMemo(() => {
    const all = object(current)
      ? Array.from(traceValues(prior ?? {}, current))
      : [];
    const changes = prior ? all.filter((row) => row.changed) : [];
    return {
      all,
      changes,
      firstChange: changes[0] ? all.indexOf(changes[0]) : 0,
    };
  }, [prior, current]);
  const filtered = prior !== null && onlyChanges;
  const { page, pager } = useAnalysisPage({
    label: "Trace state values",
    rows: filtered ? changes : all,
    initialRow: filtered ? 0 : firstChange,
    pageSize: 25,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });
  if (!object(current)) return <p>State values unavailable.</p>;
  return (
    <div ref={list}>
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
      {filtered && !page.length ? (
        <p role="status">No state values changed at this step.</p>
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
