// SPDX-License-Identifier: MIT
import { useRef, useState, type ReactNode } from "react";
import { useChanged } from "./useChanged";

// A new selection resets to the page containing initialRow, normally the first.
export function useAnalysisPage<T>({
  label,
  rows,
  pageSize,
  initialRow = 0,
  onMove,
  showLabel,
}: {
  label: string;
  rows: readonly T[];
  pageSize: number;
  initialRow?: number;
  onMove?: (start: number) => void;
  showLabel?: boolean;
}) {
  const initialStart =
    initialRow > 0 && initialRow < rows.length
      ? Math.floor(initialRow / pageSize) * pageSize
      : 0;
  const [start, setStart] = useState(initialStart);
  if (useChanged([rows, initialRow, pageSize]) && start !== initialStart)
    setStart(initialStart);
  const end = Math.min(start + pageSize, rows.length);
  function move(to: number) {
    if (to < 0 || to >= rows.length) return;
    onMove?.(to);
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
  initialRow = 0,
  onMove,
  children,
}: {
  label: string;
  rows: readonly T[];
  initialRow?: number;
  onMove?: (start: number) => void;
  children: (row: T, index: number) => ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { pager, start, page } = useAnalysisPage({
    label,
    rows,
    pageSize: 25,
    initialRow,
    onMove: (to) => {
      list.current?.scrollIntoView({ block: "start" });
      onMove?.(to);
    },
  });
  return (
    <div ref={list}>
      {pager}
      {page.map((row, i) => children(row, start + i))}
    </div>
  );
}
