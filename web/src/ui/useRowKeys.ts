// SPDX-License-Identifier: MIT
// The keys of a list of rows, one of which can be open: the arrows, Page
// Up and Down, Home and End go from row to row, Escape closes what is open,
// then leaves, and Tab comes to one row. It knows its rows only by what is on
// the page: what one can go to has `data-row`, with a name where it opens
// something, and `data-row-of` with another's name where it is folded into
// that one. The rows are drawn by whoever calls it, all of them: a list that
// draws only what is near (the plan's) needs more.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { isPlainKey, pageStep } from "../search-keys";

/** An open row follows once one rests on another this long: those passed on
 * the way are not read. */
const restMs = 90;

export function useRowKeys(
  list: RefObject<HTMLElement | null>,
  {
    open,
    onSelect,
    onLeave,
    follows,
  }: {
    /** The name of the open row. */
    open: string | null;
    onSelect: (name: string | null) => void;
    /** Escape with nothing open. */
    onLeave: () => void;
    /** Whether an open row goes along with the focus: not where what it opens
     * stands between the rows, which would move under the keys. */
    follows: boolean;
  },
) {
  const rows = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []),
  ];
  const named = (name: string | null | undefined) =>
    name ? rows().find((row) => row.dataset.row === name) : undefined;
  /** The row the focus was on last. */
  const last = useRef<HTMLElement | null>(null);
  /** Whether it is still there, not at something between the rows. */
  const isOnRow = useRef(false);
  /** The row Tab comes to: that one, or the one it is folded into, or the open
   * one, or the first. */
  const stop = () => {
    const { row, rowOf } = last.current?.dataset ?? {};
    const isHere = last.current && list.current?.contains(last.current);
    return (
      (isHere ? last.current : (named(row) ?? named(rowOf))) ??
      named(open) ??
      rows()[0]
    );
  };
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resting.current), []);
  // After every drawing: which rows there are is known only then.
  useLayoutEffect(() => {
    const one = stop();
    for (const row of rows()) row.tabIndex = row === one ? 0 : -1;
    // A row that went with the focus on it hands it on.
    if (
      isOnRow.current &&
      last.current?.isConnected === false &&
      document.activeElement === document.body
    )
      one?.focus();
  });
  const go = (row: HTMLElement) => {
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  };
  return {
    /** To the next row, or the one before, from wherever one is: an open row
     * goes along. */
    step: (by: 1 | -1) => {
      const all = rows().filter((row) => row.dataset.row);
      const at = all.indexOf(document.activeElement as HTMLElement);
      const row =
        at < 0
          ? (named(open) ?? all[0])
          : all[Math.min(all.length - 1, Math.max(0, at + by))];
      if (!row) return;
      go(row);
      if (open) onSelect(row.dataset.row!);
    },
    /** Puts the focus on a row, or where it was, the open row or the first;
     * whether there is one. */
    focus: (name?: string, options?: FocusOptions) => {
      const row = name === undefined ? stop() : named(name);
      row?.focus(options);
      return !!row;
    },
    onFocus: ({ target }: FocusEvent<HTMLElement>) => {
      const row = target.closest<HTMLElement>("[data-row]");
      isOnRow.current = !!row;
      if (!row) return;
      last.current = row;
      for (const other of rows()) other.tabIndex = other === row ? 0 : -1;
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (!isPlainKey(event) || event.defaultPrevented) return;
      // A field or a menu in a row has its own.
      if (
        (event.target as Element).closest(
          "input, textarea, select, [role=menu]",
        )
      )
        return;
      // Where the focus is counts, not what was still to open.
      clearTimeout(resting.current);
      if (event.key === "Escape") {
        if (open) onSelect(null);
        else onLeave();
      } else {
        const all = rows();
        const index = all.indexOf(event.target as HTMLElement);
        const end = all.length - 1;
        const to: Record<string, number> = {
          ArrowDown: index + 1,
          ArrowUp: index - 1,
          PageDown: index + pageStep,
          PageUp: index - pageStep,
          Home: 0,
          End: end,
        };
        if (index < 0 || !(event.key in to)) return;
        const row = all[Math.min(end, Math.max(0, to[event.key]!))]!;
        go(row);
        const name = row.dataset.row;
        if (follows && open && name && name !== open)
          resting.current = setTimeout(() => {
            if (document.activeElement === row) onSelect(name);
          }, restMs);
      }
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
