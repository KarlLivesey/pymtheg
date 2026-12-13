// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef } from "react";

/** Return to the row that opened the reader, even after following links
 * inside it. The list scrolls independently on wide screens. */
export function useRecordNavigation(
  selected: string | undefined,
  close: () => void,
) {
  const back = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const origin = useRef<{
    row: HTMLButtonElement;
    pageTop: number;
    workspaceTop: number;
    listTop: number;
  } | null>(null);
  const returning = useRef(false);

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

  return { back, search, remember, returnToList };
}
