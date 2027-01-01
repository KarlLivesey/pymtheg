// SPDX-License-Identifier: MIT
// Which rows of a long list are in view, whatever scrolls: the list on a
// wide screen, the page on a phone. Rows have one height, so the whole list
// has its true length and any row its place without being drawn (list-lines.ts).
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { ListLines } from "./list-lines";

const phone = window.matchMedia("(max-width: 700px)");
const coarse = window.matchMedia("(pointer: coarse)");
const onMedia = (notify: () => void) => {
  const changing = [phone, coarse];
  for (const one of changing) one.addEventListener("change", notify);
  window.addEventListener("resize", notify);
  return () => {
    for (const one of changing) one.removeEventListener("change", notify);
    window.removeEventListener("resize", notify);
  };
};
/** Two lines on a phone, room for a finger; more where the reader has made
 * the text larger. */
const rowHeightNow = () => {
  const text = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const height = phone.matches ? 60 : coarse.matches ? 44 : 36;
  return Math.round(height * Math.max(1, text / 16));
};
export const useRowHeight = () => useSyncExternalStore(onMedia, rowHeightNow);

/** The nearest element round `element` that scrolls it up and down: one that
 * could, but holds all of it, does not. None: the page does. */
function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (
      at !== document.body &&
      at.scrollHeight > at.clientHeight + 1 &&
      /auto|scroll/.test(getComputedStyle(at).overflowY)
    )
      return at;
  return null;
}
/** The part of the window through which the list is seen. */
function windowOf(list: Element) {
  const box = scrollerOf(list)?.getBoundingClientRect();
  return {
    top: Math.max(0, box?.top ?? 0),
    bottom: Math.min(window.innerHeight, box?.bottom ?? window.innerHeight),
  };
}

/** Rows drawn beyond either edge, so that a quick scroll meets them. */
const beyond = 12;

export function useRowsInView(
  list: RefObject<HTMLElement | null>,
  total: number,
  lines: ListLines,
  /** The rows drawn, and the one at the top. */
  onSee: (from: number, to: number, top: number) => void,
  /** The list is about to go: what moves it now is not the person. */
  leaving: () => boolean,
) {
  const [range, setRange] = useState<[number, number]>([0, 40]);
  /** Where the list begins, in the window, as it was last seen. */
  const begins = useRef<number | undefined>(undefined);
  /** Taken as it scrolls and as a line is pressed: once the list has given its
   * place to a record it is too late. */
  const note = () => {
    const element = list.current;
    if (element?.getClientRects().length)
      begins.current = element.getBoundingClientRect().top;
  };
  const going = useEffectEvent(leaving);
  const look = useEffectEvent(() => {
    const element = list.current;
    if (!element?.getClientRects().length) return;
    const { top } = element.getBoundingClientRect();
    if (!leaving()) begins.current = top;
    const seen = windowOf(element);
    const from = Math.max(0, lines.rowAt(seen.top - top) - beyond),
      to = Math.max(from, lines.rowAt(seen.bottom - top) + 1 + beyond);
    setRange((old) => (old[0] === from && old[1] === to ? old : [from, to]));
    onSee(
      from,
      Math.min(to, Math.max(0, total - 1)),
      Math.max(0, lines.rowAt(seen.top - top + lines.height / 2)),
    );
  });
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    let frame = 0;
    const later = (event?: unknown) => {
      if (event instanceof Event && !going() && element.getClientRects().length)
        begins.current = element.getBoundingClientRect().top;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        look();
      });
    };
    const size = new ResizeObserver(later);
    // At once as well, and as the list grows with what is found.
    size.observe(element);
    size.observe(document.documentElement);
    for (let at = element.parentElement; at; at = at.parentElement)
      if (/auto|scroll/.test(getComputedStyle(at).overflowY)) size.observe(at);
    document.addEventListener("scroll", later, {
      capture: true,
      passive: true,
    });
    // Left before the next frame: seen as it is, ahead of who stores it.
    const leaving = () => look();
    window.addEventListener("pagehide", leaving, { capture: true });
    return () => {
      window.removeEventListener("pagehide", leaving, { capture: true });
      cancelAnimationFrame(frame);
      size.disconnect();
      document.removeEventListener("scroll", later, { capture: true });
    };
  }, [list]);
  /** Brings a row into view, drawn or not. */
  const reveal = (index: number) => {
    const element = list.current;
    if (!element) return;
    const { top } = element.getBoundingClientRect(),
      seen = windowOf(element);
    const starts = top + lines.startOf(index),
      ends = top + lines.topOf(index) + lines.heightOf(index);
    const by =
      starts < seen.top
        ? starts - seen.top - 4
        : ends > seen.bottom
          ? ends - seen.bottom + 4
          : 0;
    if (by) (scrollerOf(element) ?? window).scrollBy({ top: by });
  };
  /** Puts the list back where it began when it was last seen, with what was on
   * line `was` then and is on line `is` now at the same height. */
  const comeBack = (was: number, is: number) => {
    const element = list.current;
    if (!element || begins.current === undefined) return;
    const top =
      element.getBoundingClientRect().top -
      begins.current +
      lines.topOf(is) -
      lines.topOf(was);
    (scrollerOf(element) ?? window).scrollBy({ top });
  };
  /** Puts a row at the top of a list that scrolls by itself. Where the page
   * scrolls, it knows its own place (useScrollMemory). False where that would
   * move what someone is at work in: nothing is moved then. */
  const begin = (index: number) => {
    const element = list.current;
    const scroller = element && scrollerOf(element);
    if (!scroller) return true;
    const at = document.activeElement;
    if (at !== scroller && scroller.contains(at) && !element.contains(at))
      return false;
    const top =
      element.getBoundingClientRect().top +
      lines.startOf(index) -
      windowOf(element).top;
    scroller.scrollBy({ top });
    return true;
  };
  const from = Math.min(range[0], Math.max(0, total - 1)),
    to = Math.min(range[1], total - 1);
  return {
    from,
    to,
    /** About the first in view: some above it are drawn as well. */
    first: from && Math.min(to, from + beyond),
    reveal,
    begin,
    note,
    comeBack,
  };
}
