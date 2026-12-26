// SPDX-License-Identifier: MIT
// The views of one thing, side by side; the current one is underlined.
import type { ReactNode } from "react";
import "./tabs.css";

/** How many of something a view has to say; none says nothing. `said` is the
 * number in words, for a screen reader. */
export interface TabCount {
  n: number;
  said: string;
  look?: "danger" | "look" | undefined;
}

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
  tabs: readonly (readonly [
    id: Id,
    title: string,
    count?: TabCount | undefined,
  ])[];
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
      {tabs.map(([id, title, count]) => (
        <button
          key={id}
          type="button"
          className="tab"
          aria-pressed={current === id}
          aria-controls={controls}
          aria-description={count?.n ? count.said : undefined}
          onClick={() => onChoose(id)}
        >
          {title}
          {!!count?.n && (
            <>
              {" "}
              <span className={`tab-count ${count.look ?? ""}`} aria-hidden>
                {count.n.toLocaleString("en")}
              </span>
            </>
          )}
        </button>
      ))}
      {children}
    </nav>
  );
}
