// SPDX-License-Identifier: MIT
import { useLayoutEffect, type RefObject } from "react";

/** The page keeps as much room free below as something takes that covers its
 * foot: so far it scrolls, and what has the focus is never hidden under it. */
export function useRoomBelow(
  covers: RefObject<HTMLElement | null>,
  name: "--notices-height" | "--say-height",
) {
  useLayoutEffect(() => {
    const element = covers.current;
    if (!element) return;
    const { style } = document.documentElement;
    const room = new ResizeObserver(() =>
      style.setProperty(name, `${element.offsetHeight}px`),
    );
    room.observe(element, { box: "border-box" });
    return () => {
      room.disconnect();
      style.removeProperty(name);
    };
  }, [covers, name]);
}
