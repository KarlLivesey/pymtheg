// SPDX-License-Identifier: MIT
// The views of one thing, side by side; the current one is underlined.
import type { ReactNode } from "react";
import "./tabs.css";

export function Tabs<Id extends string>({
  label,
  tabs,
  current,
  onChoose,
  controls,
  className = "",
  children,
}: {
  label: string;
  tabs: readonly (readonly [id: Id, title: string])[];
  current: Id;
  onChoose: (id: Id) => void;
  /** The element that shows the chosen view. */
  controls?: string;
  className?: string;
  /** What shares the row with the views. */
  children?: ReactNode;
}) {
  return (
    <nav className={`tabs ${className}`.trim()} aria-label={label}>
      {tabs.map(([id, title]) => (
        <button
          key={id}
          type="button"
          className="tab"
          aria-pressed={current === id}
          aria-controls={controls}
          onClick={() => onChoose(id)}
        >
          {title}
        </button>
      ))}
      {children}
    </nav>
  );
}
