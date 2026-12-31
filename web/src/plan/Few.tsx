// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Links shown before one asks for all of them. */
const atFirst = 8;

/** A list with a heading; the first few, then all when asked. */
export function Few({
  label,
  total,
  onMore,
  children,
}: {
  label: string;
  /** How many there are, where not all of them are here yet. */
  total?: number;
  /** Asks for more of those that are not here. */
  onMore?: () => void;
  children: ReactNode[];
}) {
  const count = total ?? children.length;
  return (
    <section aria-label={label} className="inspector-links">
      <h3 tabIndex={-1}>
        {label}
        {count > atFirst && <small> {count}</small>}
      </h3>
      <FewLines count={count} onMore={onMore}>
        {children}
      </FewLines>
    </section>
  );
}

/** Its lines alone, where the heading is another. */
export function FewLines({
  count,
  onMore,
  children,
}: {
  count: number;
  onMore?: (() => void) | undefined;
  children: ReactNode[];
}) {
  const [all, setAll] = useState(false);
  const shown = all ? children : children.slice(0, atFirst);
  // The button goes with its press: on to the first that it brought.
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (all)
      list.current?.children[atFirst]
        ?.querySelector<HTMLElement>("a, button")
        ?.focus();
  }, [all]);
  return (
    <>
      <ul ref={list}>{shown}</ul>
      {shown.length < count && (
        <button
          type="button"
          className="text-link"
          onClick={() => (all ? onMore?.() : setAll(true))}
        >
          {children.length < count ? "Show more" : `Show all ${count}`}
        </button>
      )}
    </>
  );
}
