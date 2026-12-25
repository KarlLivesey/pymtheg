// SPDX-License-Identifier: MIT
// Back and Forward come back to where one was: how far the page was scrolled
// and which control had the focus, for each entry of the browser's history.
import { useEffect, useLayoutEffect, type RefObject } from "react";
import { entryKey, type Ask } from "./useAddress";

const storeKey = "pymtheg-scroll";
/** Said by a view that has put itself back in its place. */
export const placed = "pymtheg-placed";
type Spot = { top: number; control: string };

function readSpots(): Record<string, Spot> {
  try {
    return JSON.parse(sessionStorage.getItem(storeKey) ?? "{}") as Record<
      string,
      Spot
    >;
  } catch {
    // Unreadable or refused: the page opens at its start.
    return {};
  }
}
// The browser would put back what it saw of an entry, at a moment of its own:
// often the end of a page that had just become shorter.
history.scrollRestoration = "manual";
const spots = readSpots();
const maxSpots = 100;

const words = (element: Element | null) =>
  element?.matches("a, button")
    ? (element.getAttribute("aria-label") ?? element.textContent ?? "").trim()
    : "";

export function useScrollMemory(
  main: RefObject<HTMLElement | null>,
  ask: Ask,
  shown: string,
) {
  // Written as it happens: once the address has changed it is too late.
  useEffect(() => {
    const element = main.current;
    if (!element) return;
    const keep = (change: Partial<Spot>) => {
      const key = entryKey();
      if (!key) return;
      spots[key] = { top: 0, control: "", ...spots[key], ...change };
      const keys = Object.keys(spots);
      if (keys.length > maxSpots) delete spots[keys[0]!];
    };
    const scrolled = () =>
      keep({ top: Math.max(element.scrollTop, window.scrollY) });
    const focused = () => {
      const control = words(document.activeElement);
      if (control) keep({ control });
    };
    const save = () => {
      try {
        sessionStorage.setItem(storeKey, JSON.stringify(spots));
      } catch {
        // Storage refused: it still works until a reload.
      }
    };
    element.addEventListener("scroll", scrolled, { passive: true });
    window.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("focusin", focused);
    window.addEventListener("pagehide", save);
    return () => {
      element.removeEventListener("scroll", scrolled);
      window.removeEventListener("scroll", scrolled);
      element.removeEventListener("focusin", focused);
      window.removeEventListener("pagehide", save);
    };
  }, [main]);

  // Another view starts at its top.
  useLayoutEffect(() => {
    main.current?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [main, shown]);

  // What was asked for may still be read: tried again as the view grows,
  // until it is there or the person does something else.
  useEffect(() => {
    const element = main.current;
    const spot = spots[entryKey()];
    if (!element || !spot || (!spot.top && !spot.control)) return;
    const { top, control } = spot;
    const stop = new AbortController();
    const { signal } = stop;
    let focus = ask.count > 0;
    const look = () => {
      if (signal.aborted) return;
      const page = window.matchMedia("(max-width: 700px)").matches;
      (page ? window : element).scrollTo({ top });
      const at = page ? window.scrollY : element.scrollTop;
      const active = document.activeElement;
      if (
        focus &&
        (!active || active === document.body || active === element)
      ) {
        const back = control
          ? [...element.querySelectorAll<HTMLElement>("a, button")].find(
              (e) => words(e) === control && e.getClientRects().length,
            )
          : undefined;
        if (back) back.focus({ preventScroll: true });
        focus = !back && !!control;
      } else focus = false;
      if (Math.abs(at - top) < 2 && !focus) stop.abort();
    };
    const growing = new MutationObserver(look);
    growing.observe(element, { childList: true, subtree: true });
    for (const type of [
      "pointerdown",
      "keydown",
      "wheel",
      "touchstart",
      placed,
    ])
      window.addEventListener(type, () => stop.abort(), {
        signal,
        passive: true,
      });
    signal.addEventListener("abort", () => growing.disconnect());
    look();
    return () => stop.abort();
  }, [main, ask.count]);
}
