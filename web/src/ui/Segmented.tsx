// SPDX-License-Identifier: MIT
// One choice out of a few, all in sight: how something is shown, or which
// part of a list.
import "./segmented.css";

export function Segmented<Id extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [id: Id, title: string])[];
  value: Id;
  onChange: (id: Id) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([id, title]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}
