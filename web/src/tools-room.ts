// SPDX-License-Identifier: MIT
// Whether the views of a place, its filter and what can be done there have
// room in one line. Where they have not, the filter takes a line of its own,
// and what can be done stays beside the views: no line has one button alone.
import { useLayoutEffect, type RefObject } from "react";

const number = (length: string) => Number.parseFloat(length) || 0;

/** What a part of the row needs: its controls side by side, a field at its
 * narrowest. A count takes what is left, and needs nothing. */
function needOf(part: Element): number {
  const controls = [...part.children].filter(
    (one) => !one.matches(".count") && one.getClientRects().length > 0,
  );
  const { columnGap, paddingLeft } = getComputedStyle(part);
  return controls.reduce(
    (sum, one, i) =>
      sum +
      (i ? number(columnGap) : number(paddingLeft)) +
      (one.matches(".search, .run-controls > select")
        ? number(getComputedStyle(one).minWidth)
        : one.matches(".run-controls")
          ? needOf(one)
          : one.getBoundingClientRect().width),
    0,
  );
}

function isTooNarrow(tools: HTMLElement): boolean {
  const { paddingLeft, paddingRight, columnGap } = getComputedStyle(tools),
    needs = [...tools.children].map(needOf).filter((need) => need > 0);
  const room = tools.clientWidth - number(paddingLeft) - number(paddingRight);
  return (
    needs.reduce((sum, need) => sum + need, 0) +
      number(columnGap) * (needs.length - 1) >
    room
  );
}

/** Marks the row where its filter has to stand in a line of its own. */
export function useToolsRoom(row: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const tools = row.current;
    if (!tools) return;
    // Always as one line is: its answer must not depend on the answer before.
    // First what is only told gives way, such as the key beside a button.
    const measure = () => {
      tools.removeAttribute("data-in-two");
      tools.removeAttribute("data-short");
      if (!isTooNarrow(tools)) return;
      tools.setAttribute("data-short", "");
      if (isTooNarrow(tools)) tools.setAttribute("data-in-two", "");
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(tools);
    // What comes and goes in it, and a label that gets longer.
    const parts = new MutationObserver(measure);
    parts.observe(tools, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    measure();
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, [row]);
}
