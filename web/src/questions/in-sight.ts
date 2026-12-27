// SPDX-License-Identifier: MIT
import type { SyntheticEvent } from "react";

/** A field stands above the bar with the buttons that belong to it, when it
 * gets the focus and as it grows. Room kept by `scroll-margin` does not do
 * that: only the nearest box that scrolls regards it, and the page is none. */
export function staysInSight({ currentTarget }: SyntheticEvent<HTMLElement>) {
  currentTarget.parentElement
    ?.querySelector(":scope > .answer-actions")
    ?.scrollIntoView({ block: "nearest" });
  currentTarget.scrollIntoView({ block: "nearest" });
}
