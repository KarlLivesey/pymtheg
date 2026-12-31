// SPDX-License-Identifier: MIT
/** Nobody holds the focus: it is nowhere, on what just went away, or on what
 * only holds `next`. Else someone is at work there, and it is left to them. */
export function isFocusFree(next: Element) {
  const at = document.activeElement;
  return (
    !at ||
    at === document.body ||
    at.contains(next) ||
    !at.getClientRects().length
  );
}

/** From a control that goes with its press: the focus stays with the page. */
export function focusPage(from: Element) {
  from.closest("main")?.focus({ preventScroll: true });
}
