// SPDX-License-Identifier: MIT
import { traceValues } from "../../src/reporting/trace";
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
  if (!object(current)) return <p>State values unavailable.</p>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>State</th>
          <th>Previous</th>
          <th>Current</th>
        </tr>
      </thead>
      <tbody>
        {Array.from(
          traceValues(prior ?? {}, current),
          ({ name, before, after, changed }) => {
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
          },
        )}
      </tbody>
    </table>
  );
}
