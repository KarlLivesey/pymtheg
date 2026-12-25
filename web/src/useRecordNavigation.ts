// SPDX-License-Identifier: MIT
import { isPlainKey, pageStep } from "./search-keys";
import type { useDocumentSearch } from "./useDocumentSearch";
import type { useRecordsPage } from "./useRecordsPage";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
} from "react";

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
  listing?:
    | ReturnType<typeof useRecordsPage>
    | ReturnType<typeof useDocumentSearch>,
  /** Whether the browser's Back closed the reader; asked once. */
  wentBack?: () => boolean,
) {
  const back = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const origin = useRef<{
    row: HTMLButtonElement;
    pageTop: number;
    workspaceTop: number;
    listTop: number;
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
  const page = listing?.page;
  const exact = page && "items" in page && page.items[0]?.exact;
  const key = listing?.submittedKey;
  useLayoutEffect(() => {
    if (!key || !page || document.activeElement !== search.current) return;
    const row = results.current?.querySelector("button");
    row?.focus();
    if (key === "Enter" && exact) row?.click();
  }, [key, page, exact]);

  // Jump past the filters without changing normal Tab order.
  function navigate(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    const fromSearch = event.target === search.current;
    let target: HTMLElement | null | undefined;
    if (fromSearch) {
      if (event.key !== "ArrowDown" && event.key !== "Enter") return;
      if (listing && !listing.page && listing.pending) {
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
    if (fromSearch && event.key === "Enter" && exact) target.click();
  }

  function remember(row: HTMLButtonElement) {
    // The page scrolls on phones and the workspace scrolls on tablets.
    origin.current = {
      row,
      pageTop: window.scrollY,
      workspaceTop: row.closest("main")?.scrollTop ?? 0,
      listTop: row.closest("ul")?.scrollTop ?? 0,
    };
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
      }
      back.current.focus({ preventScroll: true });
      back.current.scrollIntoView({
        block: besideList ? "nearest" : "start",
      });
      return;
    }
    if (cameBack() || returning.current) {
      const saved = origin.current;
      let target: HTMLElement | null = search.current;
      if (saved?.row.getClientRects().length) {
        target = saved.row;
        target.closest("ul")?.scrollTo({ top: saved.listTop });
        target.closest("main")?.scrollTo({ top: saved.workspaceTop });
        window.scrollTo({ top: saved.pageTop });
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
