// SPDX-License-Identifier: MIT
// Back and Forward come back to where one was: how far the page and whatever
// scrolls by itself inside it were scrolled, and which control had the focus,
// for each entry of the browser's history.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  type RefObject,
} from "react";
import { readAddress } from "./address";
import { entryKey, type Ask } from "./useAddress";
import { shownAt } from "./usePlaces";

const storeKey = "pymtheg-places";
/** Said by a view that has put itself back in its place. */
export const placed = "pymtheg-placed";
const leaving = "pymtheg-leaving";
/** Said right before what was asked for takes the place of what is shown: the
 * browser tells of a scroll a frame late, and then of the new view. */
export const sayLeaving = () => window.dispatchEvent(new Event(leaving));
interface Spot {
  /** How far down each part was, by its name. */
  at: Record<string, number>;
  control: string;
}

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

const visible = (part: Element) => part.getClientRects().length > 0;
const page = "page";
/** The window round it, where that is too low for all that stands there. */
const around = "window";
/** What scrolls the whole view: the page on a phone, else the main part. */
const pageOf = (main: HTMLElement) =>
  window.matchMedia("(max-width: 700px)").matches
    ? document.documentElement
    : main;
/** The parts of one kind that are shown. */
const alike = (main: HTMLElement, kind: string) =>
  [...main.querySelectorAll(kind)].filter(visible);
/** The name of a part: the same when its view is drawn anew. */
function nameOf(main: HTMLElement, part: Element) {
  if (part === pageOf(main)) return page;
  if (part === document.documentElement) return around;
  const [first] = part.classList;
  const kind = part.localName + (first ? `.${CSS.escape(first)}` : "");
  return `${alike(main, kind).indexOf(part)} ${kind}`;
}
function partOf(main: HTMLElement, name: string) {
  if (name === page) return pageOf(main);
  if (name === around) return document.documentElement;
  const [index, kind] = name.split(" ") as [string, string];
  return alike(main, kind)[Number(index)];
}

export function toTop(main: Element | null | undefined) {
  main?.scrollTo({ top: 0 });
  window.scrollTo({ top: 0 });
}

/** All that has ever been scrolled: nothing else is away from its top. */
const moved = new Set<Element>();
function movedNow() {
  for (const part of moved) if (!part.isConnected) moved.delete(part);
  return [...moved].filter(visible);
}
/** An entry is being put back in its place: until then that place counts, not
 * where its parts happen to be. */
let holding: { scrolled: (part: Element) => boolean } | undefined;

export function useScrollMemory(
  main: RefObject<HTMLElement | null>,
  ask: Ask,
  shown: string,
) {
  // An entry is left before its address is: a form asked for from the map.
  const isHere = useEffectEvent(() => {
    const address = readAddress(location.hash);
    return !address || shownAt(address) === shown;
  });
  // Written as it happens: once the address has changed it is too late.
  useEffect(() => {
    const element = main.current;
    if (!element) return;
    const keep = (control = spots[entryKey()]?.control ?? "") => {
      const key = entryKey();
      if (!key || !isHere()) return;
      const at =
        holding && spots[key]
          ? spots[key].at
          : Object.fromEntries(
              movedNow().map((part) => [nameOf(element, part), part.scrollTop]),
            );
      spots[key] = { at, control };
      const keys = Object.keys(spots);
      if (keys.length > maxSpots) delete spots[keys[0]!];
    };
    const scrolled = ({ target }: Event) => {
      const part = target === document ? document.documentElement : target;
      if (
        !(part instanceof Element) ||
        !(part === document.documentElement || element.contains(part))
      )
        return;
      moved.add(part);
      if (!holding || holding.scrolled(part)) keep();
    };
    const leave = () => {
      moved.add(pageOf(element));
      keep();
    };
    const press = ({ target }: Event) => {
      // The browser may not have told of the last scrolling yet.
      moved.add(pageOf(element));
      let at = target instanceof Element ? target : null;
      for (; at; at = at.parentElement) if (at.scrollTop) moved.add(at);
      keep();
    };
    // A view that opens takes the focus before it says its address: the entry
    // is the one there is once it has.
    const focused = () =>
      queueMicrotask(() => {
        const control = words(document.activeElement);
        if (control) keep(control);
      });
    const save = () => {
      keep();
      try {
        sessionStorage.setItem(storeKey, JSON.stringify(spots));
      } catch {
        // Storage refused: it still works until a reload.
      }
    };
    const stop = new AbortController();
    const { signal } = stop;
    // Scrolling does not bubble: what is inside is heard on the way down, and
    // a press before anything answers it.
    const early = { signal, capture: true, passive: true };
    window.addEventListener("scroll", scrolled, early);
    window.addEventListener("click", press, early);
    window.addEventListener("keydown", press, early);
    window.addEventListener(leaving, leave, { signal });
    element.addEventListener("focusin", focused, { signal });
    window.addEventListener("pagehide", save, { signal });
    return () => stop.abort();
  }, [main]);

  // Another view starts at its top.
  useLayoutEffect(() => toTop(main.current), [main, shown]);

  // What was asked for may still be read, and more may come above it when it
  // is there: set again with every change, until the person does something.
  useEffect(() => {
    const element = main.current;
    const key = entryKey(),
      spot = spots[key];
    if (!element || !spot) return;
    const { at, control } = spot;
    const stop = new AbortController();
    const { signal } = stop;
    /** Where each part was put, and how far it could go then. */
    const put = new Map<Element, { top: number; most: number }>();
    const most = (part: Element) => part.scrollHeight - part.clientHeight;
    const set = (part: Element, top: number) => {
      if (Math.abs(part.scrollTop - top) >= 1) part.scrollTop = top;
      put.set(part, { top: part.scrollTop, most: most(part) });
    };
    // What a view does with a change, it does before the second frame after.
    let changing = 0;
    const settle = () => {
      cancelAnimationFrame(changing);
      changing = requestAnimationFrame(() => {
        changing = requestAnimationFrame(() => (changing = 0));
      });
    };
    let focus = ask.count > 0;
    const look = () => {
      if (signal.aborted) return;
      // One has gone on from there.
      if (entryKey() !== key) return stop.abort();
      const named = new Set<Element>();
      for (const [name, top] of Object.entries(at)) {
        const part = partOf(element, name);
        if (!part) continue;
        named.add(part);
        set(part, top);
      }
      for (const part of movedNow()) if (!named.has(part)) set(part, 0);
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
    const hold = {
      /** Whether it was the person, by whatever means, who scrolled a part. */
      scrolled(part: Element) {
        const was = put.get(part);
        if (was && Math.abs(part.scrollTop - was.top) < 1) return false;
        if (changing || (was && was.most !== most(part))) {
          look();
          return false;
        }
        stop.abort();
        return true;
      },
    };
    const growing = new MutationObserver(() => {
      settle();
      look();
    });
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
    signal.addEventListener("abort", () => {
      growing.disconnect();
      cancelAnimationFrame(changing);
      if (holding === hold) holding = undefined;
    });
    holding = hold;
    settle();
    look();
    return () => stop.abort();
  }, [main, ask.count]);
}
