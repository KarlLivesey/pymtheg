// SPDX-License-Identifier: MIT
// One choice out of a few, all in sight: how something is shown, or which
// part of a list.
import { WaitsCount } from "./WaitsCount";
import "./segmented.css";

export function Segmented<Id extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [id: Id, title: string, waits?: number])[];
  /** None where something else is seen in their place. */
  value: Id | null;
  onChange: (id: Id) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([id, title, waits]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          aria-description={waits ? `${waits} wait for you` : undefined}
          onClick={() => onChange(id)}
        >
          {title}
          <WaitsCount waits={waits} />
        </button>
      ))}
    </div>
  );
}
