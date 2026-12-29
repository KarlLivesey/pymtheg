// SPDX-License-Identifier: MIT
import { isPlainKey, pageStep } from "./search-keys";
import type { useSearchSubmission } from "./useSearchSubmission";
import { isFocusFree } from "./free-focus";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
} from "react";
import { isPhone } from "./useCompactArchitecture";

/** Walk only the rows we need, stopping at either end of the loaded list. */
function movePage(row: Element, forward: boolean) {
  let current = row;
  for (let i = 0; i < pageStep; i++) {
    const next = forward
      ? current.nextElementSibling
      : current.previousElementSibling;
    if (!next) break;
    current = next;
  }
  return current.querySelector("button");
}

/** Return to the row that opened the reader, even after following links
 * inside it. The list scrolls independently on wide screens. */
export function useRecordNavigation(
  selected: string | undefined,
  close: () => void,
  /** A key that is pressed before the rows are there waits for them. */
  listing: { isAwaited: boolean } & Pick<
    ReturnType<typeof useSearchSubmission>,
    "submittedKey" | "setSubmittedKey"
  >,
  /** Whether the browser's Back closed the reader; asked once. */
  wentBack?: () => boolean,
) {
  const back = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  /** The row, and how far down all that scrolls it was. */
  const origin = useRef<{
    row: HTMLButtonElement;
    tops: [Element, number][];
  } | null>(null);
  const returning = useRef(false);
  const cameBack = useEffectEvent(() => wentBack?.() ?? false);
  const reveal = useRef<HTMLElement | null>(null);

  // A browser scroll (for example Ctrl+End) can finish after the next
  // key has already focused a visible row. Reveal it once more when that
  // scroll ends, unless the user has moved on.
  useLayoutEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const clear = () => {
      reveal.current = null;
    };
    for (const type of ["keydown", "pointerdown", "wheel", "focusout"])
      document.addEventListener(type, clear, options);
    document.addEventListener(
      "scrollend",
      (event) => {
        const row = reveal.current;
        if (
          !row ||
          !(event.target instanceof Node) ||
          !event.target.contains(row)
        )
          return;
        clear();
        if (document.activeElement === row)
          row.scrollIntoView({ block: "nearest" });
      },
      options,
    );
    return () => controller.abort();
  }, []);

  // Enter or Down can precede the results. The search owns the submission
  // so changing filters or leaving the field cancels it.
  const { isAwaited, submittedKey: key } = listing;
  useLayoutEffect(() => {
    if (!key || isAwaited || document.activeElement !== search.current) return;
    const row = results.current?.querySelector("button");
    row?.focus();
  }, [key, isAwaited]);

  // Jump past the filters without changing normal Tab order.
  function navigate(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    const fromSearch = event.target === search.current;
    let target: HTMLElement | null | undefined;
    if (fromSearch) {
      if (event.key !== "ArrowDown" && event.key !== "Enter") return;
      if (isAwaited) {
        event.preventDefault();
        listing.setSubmittedKey(event.key);
        return;
      }
      target = results.current?.querySelector<HTMLButtonElement>("button");
    } else if (event.target instanceof HTMLButtonElement) {
      const row = event.target.closest("li");
      if (event.key === "Escape") target = search.current;
      if (event.key === "ArrowUp")
        target =
          row?.previousElementSibling?.querySelector("button") ??
          search.current;
      if (event.key === "ArrowDown")
        target = row?.nextElementSibling?.querySelector("button");
      if (event.key === "Home")
        target = results.current?.firstElementChild?.querySelector("button");
      if (event.key === "End")
        target = results.current?.lastElementChild?.querySelector("button");
      if (row && (event.key === "PageDown" || event.key === "PageUp"))
        target = movePage(row, event.key === "PageDown");
    }
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    // On a narrow screen keep search above as many results as will fit.
    if (fromSearch && window.matchMedia("(max-width: 1100px)").matches)
      search.current?.scrollIntoView({ block: "start" });
    target.scrollIntoView({ block: "nearest" });
    if (target !== search.current) reveal.current = target;
  }

  function remember(row: HTMLButtonElement) {
    const tops: [Element, number][] = [];
    for (let at = row.parentElement; at; at = at.parentElement)
      if (at.scrollTop) tops.push([at, at.scrollTop]);
    origin.current = { row, tops };
  }

  function returnToList() {
    returning.current = true;
    close();
  }

  useLayoutEffect(() => {
    if (selected !== undefined) {
      // Opened by an address, not by its row: that is still where to return.
      const current =
        results.current?.querySelector<HTMLButtonElement>("[aria-current]");
      if (!origin.current && current) remember(current);
      if (!back.current?.getClientRects().length) return;
      const besideList = search.current?.getClientRects().length;
      if (besideList) {
        // Only a row opening the reader should move desktop focus.
        const row = origin.current?.row;
        if (!row || document.activeElement !== row) return;
        row.scrollIntoView({ block: "nearest" });
      } else if (!isFocusFree(back.current)) return;
      back.current.focus({ preventScroll: true });
      back.current.scrollIntoView({
        block: besideList ? "nearest" : "start",
      });
      return;
    }
    if (cameBack() || returning.current) {
      const saved = origin.current;
      // A phone would open its keyboard for the field.
      let target: HTMLElement | null = isPhone()
        ? (results.current?.closest("main") ?? null)
        : search.current;
      if (saved?.row.getClientRects().length) {
        target = saved.row;
        for (const [part, top] of saved.tops) part.scrollTop = top;
      }
      target?.focus({ preventScroll: true });
      // The viewport or the results might have changed since opening.
      target?.scrollIntoView({ block: "nearest" });
      returning.current = false;
    }
    origin.current = null;
  }, [selected]);

  return { back, search, results, navigate, remember, returnToList };
}
