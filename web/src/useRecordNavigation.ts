// SPDX-License-Identifier: MIT
import { isPlainKey } from "./search-keys";
import type { useDocumentSearch } from "./useDocumentSearch";
import type { useRecordsPage } from "./useRecordsPage";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

/** Return to the row that opened the reader, even after following links
 * inside it. The list scrolls independently on wide screens. */
export function useRecordNavigation(
  selected: string | undefined,
  close: () => void,
  listing?:
    | ReturnType<typeof useRecordsPage>
    | ReturnType<typeof useDocumentSearch>,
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

  // A quick Enter can precede the results. The search owns the submission
  // so changing filters or leaving the field cancels it.
  const page = listing?.page;
  const exact = page && "items" in page && page.items[0]?.exact;
  const submitted = listing?.submitted;
  useLayoutEffect(() => {
    if (!submitted || !page || document.activeElement !== search.current)
      return;
    const row = results.current?.querySelector("button");
    row?.focus();
    if (exact) row?.click();
  }, [submitted, page, exact]);

  // Jump past the filters without changing normal Tab order.
  function navigate(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    const fromSearch = event.target === search.current;
    let target: HTMLElement | null | undefined;
    if (fromSearch) {
      if (
        event.key === "Enter" &&
        listing &&
        !listing.page &&
        listing.pending
      ) {
        event.preventDefault();
        listing.setSubmitted(true);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "Enter") return;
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
    }
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    // On a narrow screen keep search above as many results as will fit.
    if (fromSearch && window.matchMedia("(max-width: 1100px)").matches)
      search.current?.scrollIntoView({ block: "start" });
    target.scrollIntoView({ block: "nearest" });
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
    if (returning.current) {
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
