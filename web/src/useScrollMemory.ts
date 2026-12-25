// SPDX-License-Identifier: MIT
// Back and Forward come back to where one was: how far the page was scrolled
// and which control had the focus, for each entry of the browser's history.
// What scrolls by itself inside the page is kept the same way once it has a
// name, `data-place`, of its own among what is shown at one time.
import { useEffect, useLayoutEffect, type RefObject } from "react";
import { entryKey, type Ask } from "./useAddress";

const storeKey = "pymtheg-scroll";
/** Said by a view that has put itself back in its place. */
export const placed = "pymtheg-placed";
type Spot = {
  top: number;
  /** By the name of what scrolls by itself. */
  inner?: Record<string, number>;
  control: string;
};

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
    const top = () => Math.max(element.scrollTop, window.scrollY);
    const keep = (change: Partial<Spot>) => {
      const key = entryKey();
      if (!key) return;
      spots[key] = { top: top(), control: "", ...spots[key], ...change };
      const keys = Object.keys(spots);
      if (keys.length > maxSpots) delete spots[keys[0]!];
    };
    const scrolled = (event: Event) => {
      const { target } = event;
      const name = target instanceof HTMLElement && target.dataset.place;
      if (name)
        keep({
          inner: { ...spots[entryKey()]?.inner, [name]: target.scrollTop },
        });
      else if (target === element || target === document)
        keep({ top: top() });
    };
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
    // Scrolling does not bubble: what is inside is heard on the way down.
    element.addEventListener("scroll", scrolled, {
      capture: true,
      passive: true,
    });
    window.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("focusin", focused);
    window.addEventListener("pagehide", save);
    return () => {
      element.removeEventListener("scroll", scrolled, { capture: true });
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

  // What was asked for may still be read, and more may come above it when it
  // is there: set again with every change, until the person does something.
  useEffect(() => {
    const element = main.current;
    const key = entryKey(),
      spot = spots[key];
    if (!element || !spot) return;
    const { top, control } = spot;
    const inner = Object.entries(spot.inner ?? {}).filter(([, to]) => to);
    if (!top && !control && !inner.length) return;
    const stop = new AbortController();
    const { signal } = stop;
    let focus = ask.count > 0;
    const look = () => {
      if (signal.aborted) return;
      // One has gone on from there.
      if (entryKey() !== key) return stop.abort();
      const page = window.matchMedia("(max-width: 700px)").matches;
      (page ? window : element).scrollTo({ top });
      for (const [name, to] of inner) {
        const part = element.querySelector(`[data-place="${name}"]`);
        if (part) part.scrollTop = to;
      }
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
    };
    const growing = new MutationObserver(look);
    growing.observe(element, { childList: true, subtree: true });
    for (const type of [
      "pointerdown",
      // All that assistive technology sends for a press.
      "click",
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
