// SPDX-License-Identifier: MIT
import { useRef, useState, type ReactNode } from "react";
import { useChanged } from "./useChanged";

const pageSize = 25;

// Pass the report's array or a memoised selection. A new selection resets the page.
export function AnalysisList<T>({
  label,
  rows,
  children,
}: {
  label: string;
  rows: readonly T[];
  children: (row: T, index: number) => ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(0);
  if (useChanged([rows]) && start) setStart(0);
  const end = Math.min(start + pageSize, rows.length);
  function move(to: number) {
    if (to < 0 || to >= rows.length) return;
    list.current?.scrollIntoView({ block: "start" });
    setStart(to);
  }
  return (
    <div ref={list}>
      {rows.length > pageSize && (
        <nav className="analysis-pager" aria-label={label}>
          <button
            className="text-link"
            aria-disabled={start === 0}
            onClick={() => move(start - pageSize)}
          >
            Previous
          </button>
          <span role="status">
            {start + 1}–{end} of {rows.length}
          </span>
          <button
            className="text-link"
            aria-disabled={end === rows.length}
            onClick={() => move(end)}
          >
            Next
          </button>
        </nav>
      )}
      {rows.slice(start, end).map((row, i) => children(row, start + i))}
    </div>
  );
}
