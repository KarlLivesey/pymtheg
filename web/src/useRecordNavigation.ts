// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef } from "react";

/** On narrow screens the reader replaces the list. Return to the button
 * that opened it even after following more links inside the reader. */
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
  } | null>(null);
  const returning = useRef(false);

  function remember(row: HTMLButtonElement) {
    // The page scrolls on phones and the workspace scrolls on tablets.
    origin.current = {
      row,
      pageTop: window.scrollY,
      workspaceTop: row.closest("main")?.scrollTop ?? 0,
    };
  }

  function returnToList() {
    returning.current = true;
    close();
  }

  useLayoutEffect(() => {
    if (selected !== undefined) {
      // CSS hides Back when both panes fit or another view is open.
      if (back.current?.getClientRects().length) {
        back.current.focus({ preventScroll: true });
        back.current.scrollIntoView({ block: "start" });
      }
      return;
    }
    if (returning.current) {
      const saved = origin.current;
      let target: HTMLElement | null = search.current;
      if (saved?.row.getClientRects().length) {
        target = saved.row;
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
