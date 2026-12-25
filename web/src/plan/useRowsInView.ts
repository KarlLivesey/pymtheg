// SPDX-License-Identifier: MIT
// Which rows of a long list are in view, whatever scrolls: the list on a
// wide screen, the page on a phone. Rows have one height, so the whole list
// has its true length and any row its place without being drawn.
import {
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

const phone = window.matchMedia("(max-width: 700px)");
const coarse = window.matchMedia("(pointer: coarse)");
const onMedia = (notify: () => void) => {
  for (const media of [phone, coarse]) media.addEventListener("change", notify);
  return () => {
    for (const media of [phone, coarse])
      media.removeEventListener("change", notify);
  };
};
/** As plan.css draws them: two lines on a phone, room for a finger. */
const rowHeightNow = () => (phone.matches ? 60 : coarse.matches ? 44 : 36);
export const useRowHeight = () => useSyncExternalStore(onMedia, rowHeightNow);

export const usePhone = () =>
  useSyncExternalStore(onMedia, () => phone.matches);

/** The nearest element round `element` that scrolls up and down. */
function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (
      /auto|scroll/.test(getComputedStyle(at).overflowY) &&
      at !== document.body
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
  height: number,
  onSee: (from: number, to: number) => void,
) {
  const [range, setRange] = useState<[number, number]>([0, 40]);
  const look = useEffectEvent(() => {
    const element = list.current;
    if (!element?.getClientRects().length) return;
    const { top } = element.getBoundingClientRect();
    const seen = windowOf(element);
    const from = Math.max(0, Math.floor((seen.top - top) / height) - beyond),
      to = Math.max(from, Math.ceil((seen.bottom - top) / height) + beyond);
    setRange((old) => (old[0] === from && old[1] === to ? old : [from, to]));
    onSee(from, Math.min(to, Math.max(0, total - 1)));
  });
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    let frame = 0;
    const later = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        look();
      });
    };
    const size = new ResizeObserver(later);
    // At once as well, and as the list grows with what is found.
    size.observe(element);
    size.observe(scrollerOf(element) ?? document.documentElement);
    document.addEventListener("scroll", later, {
      capture: true,
      passive: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      document.removeEventListener("scroll", later, { capture: true });
    };
  }, [list]);
  /** Brings a row into view, drawn or not. */
  const reveal = (index: number) => {
    const element = list.current;
    if (!element) return;
    const at = element.getBoundingClientRect().top + index * height;
    const seen = windowOf(element);
    const by =
      at < seen.top
        ? at - seen.top - 4
        : at + height > seen.bottom
          ? at + height - seen.bottom + 4
          : 0;
    if (by) (scrollerOf(element) ?? window).scrollBy({ top: by });
  };
  return { from: range[0], to: Math.min(range[1], total - 1), reveal };
}
