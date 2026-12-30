// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from "react";

/** Follows a width of the window. */
function widthBelow(most: number) {
  const query = window.matchMedia(`(max-width: ${most}px)`);
  const subscribe = (notify: () => void) => {
    query.addEventListener("change", notify);
    return () => query.removeEventListener("change", notify);
  };
  return () => useSyncExternalStore(subscribe, () => query.matches);
}

/** Below this the filters of the records do not fit in the row of tools. */
export const useCompactArchitecture = widthBelow(1380);
/** Nothing stands beside a list any more. */
export const useNarrow = widthBelow(900);
/** The code's three columns do not fit beside what is chosen. */
export const useFoldedCode = widthBelow(1100);
/** Talk's list and what is read of it are one after the other (questions.css). */
export const useTalkInTurns = widthBelow(1100);
/** One column, the places at the bottom. */
const phoneWidth = 700;
export const usePhone = widthBelow(phoneWidth);
/** The same, asked once: for what is done and not drawn. */
export const isPhone = () =>
  window.matchMedia(`(max-width: ${phoneWidth}px)`).matches;
