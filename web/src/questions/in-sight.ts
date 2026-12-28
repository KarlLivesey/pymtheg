// SPDX-License-Identifier: MIT
import { useLayoutEffect, type RefObject, type SyntheticEvent } from "react";

function staysInSight(field: HTMLElement) {
  // Photos can stand in between.
  field
    .closest(":has(> .answer-actions)")
    ?.querySelector(":scope > .answer-actions")
    ?.scrollIntoView({ block: "nearest" });
  field.scrollIntoView({ block: "nearest" });
}
/** A field stands above the bar with the buttons that belong to it, when it
 * gets the focus and as it grows with its `words`, or what is said below it
 * does. Room kept by `scroll-margin` does not do that: only the nearest box
 * that scrolls regards it, and the page is none. */
export function useStaysInSight(
  field: RefObject<HTMLElement | null>,
  words: string,
) {
  useLayoutEffect(() => {
    const { current } = field;
    if (words && current && current === document.activeElement)
      staysInSight(current);
  }, [field, words]);
  return ({ currentTarget }: SyntheticEvent<HTMLElement>) =>
    staysInSight(currentTarget);
}
