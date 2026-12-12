// SPDX-License-Identifier: MIT
import { useRef, useState, type ReactNode } from "react";
import { useChanged } from "./useChanged";

// Pass the report's array or a memoised selection. A new selection resets the page.
export function useAnalysisPage<T>({
  label,
  rows,
  pageSize,
  onMove,
  showLabel,
}: {
  label: string;
  rows: readonly T[];
  pageSize: number;
  onMove?: () => void;
  showLabel?: boolean;
}) {
  const [start, setStart] = useState(0);
  if (useChanged([rows]) && start) setStart(0);
  const end = Math.min(start + pageSize, rows.length);
  function move(to: number) {
    if (to < 0 || to >= rows.length) return;
    onMove?.();
    setStart(to);
  }
  const pager = rows.length > pageSize && (
    <nav className="analysis-pager" aria-label={label}>
      {showLabel && <strong>{label}</strong>}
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
  );
  function showRow(index: number) {
    if (index >= 0 && index < rows.length)
      move(Math.floor(index / pageSize) * pageSize);
  }
  return { pager, start, page: rows.slice(start, end), showRow };
}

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
  const { pager, start, page } = useAnalysisPage({
    label,
    rows,
    pageSize: 25,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });
  return (
    <div ref={list}>
      {pager}
      {page.map((row, i) => children(row, start + i))}
    </div>
  );
}
