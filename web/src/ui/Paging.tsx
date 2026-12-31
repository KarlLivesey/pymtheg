// SPDX-License-Identifier: MIT
// Which of many stand there, with the way to those before and after them.
import { useLayoutEffect, useRef } from "react";

export function Paging({
  offset,
  shown,
  total,
  size,
  onAsk,
}: {
  offset: number;
  shown: number;
  total: number;
  /** How many a page has. */
  size: number;
  /** For the page that begins there. */
  onAsk: (offset: number) => void;
}) {
  const end = offset + shown,
    line = useRef<HTMLParagraphElement>(null),
    isAsked = useRef(false);
  // At either end the button goes with its press.
  useLayoutEffect(() => {
    if (isAsked.current && document.activeElement === document.body)
      line.current?.focus();
    isAsked.current = false;
  }, [offset]);
  if (total <= size) return null;
  const to = (label: string, from: number) => (
    <button
      type="button"
      className="text-link"
      onClick={() => {
        isAsked.current = true;
        onAsk(from);
      }}
    >
      {label}
    </button>
  );
  return (
    <p ref={line} tabIndex={-1} className="muted">
      {(offset + 1).toLocaleString("en")} to {end.toLocaleString("en")} of{" "}
      {total.toLocaleString("en")} {offset > 0 && to("Before", offset - size)}{" "}
      {end < total && to("Next", offset + size)}
    </p>
  );
}
