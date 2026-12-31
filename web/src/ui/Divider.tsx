// SPDX-License-Identifier: MIT
// The line between two parts side by side, moved by pointer or keys; for who
// cannot drag, a press makes the part after it as wide as it can be, and the
// next as wide as it was. That width is remembered.
import { useRef, useState } from "react";
import "./divider.css";

export interface Widths {
  /** Where it is remembered. */
  key: string;
  narrowest: number;
  /** The most there is room for now. */
  widest: () => number;
}
const within = (width: number, { narrowest, widest }: Widths) =>
  Math.round(Math.max(narrowest, Math.min(width, widest())));

/** The width that was chosen; null while none was. */
export function useKeptWidth(widths: Widths) {
  const [width, setWidth] = useState(() => {
    try {
      const kept = Number(localStorage.getItem(widths.key));
      if (kept) return within(kept, widths);
    } catch {
      // Storage refused: it opens at its usual width.
    }
    return null;
  });
  return [width, setWidth] as const;
}

export function Divider({
  label,
  widths,
  width: asked,
  setWidth,
}: {
  label: string;
  widths: Widths;
  /** As it was chosen; what there is room for of it is shown. */
  width: number;
  setWidth: (width: number) => void;
}) {
  const width = within(asked, widths);
  const from = useRef<{ x: number; width: number } | null>(null),
    wasDragged = useRef(false),
    before = useRef(widths.narrowest);
  const keep = (next: number) => {
    setWidth(next);
    try {
      localStorage.setItem(widths.key, String(next));
    } catch {
      // It still holds until the page is left.
    }
  };
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={widths.narrowest}
      aria-valuemax={within(Infinity, widths)}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, width };
        wasDragged.current = false;
      }}
      onPointerMove={(event) => {
        const start = from.current;
        if (!start || (event.clientX === start.x && !wasDragged.current))
          return;
        wasDragged.current = true;
        setWidth(within(start.width + start.x - event.clientX, widths));
      }}
      onLostPointerCapture={() => {
        const hasMoved = from.current && from.current.width !== width;
        from.current = null;
        if (hasMoved) keep(width);
      }}
      onClick={() => {
        if (wasDragged.current) return;
        const widest = within(Infinity, widths);
        if (width === widest) return keep(within(before.current, widths));
        before.current = width;
        keep(widest);
      }}
      onKeyDown={(event) => {
        const step = { ArrowLeft: 24, ArrowRight: -24 }[event.key];
        if (!step) return;
        event.preventDefault();
        keep(within(width + step, widths));
      }}
    />
  );
}
