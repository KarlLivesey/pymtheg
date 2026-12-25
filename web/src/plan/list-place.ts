// SPDX-License-Identifier: MIT
// Where one is in the plan's list, kept for this tab's reload: the page then
// opens at the same line of the same filter.
import type { PlanFilters } from "./usePlanList";

const storeKey = "pymtheg-plan-place";
interface Place {
  filter: string;
  /** The line at the top, and the one that Tab comes to. */
  top: number;
  at: number;
}
function readPlace(): Place | undefined {
  try {
    const place = JSON.parse(
      sessionStorage.getItem(storeKey) ?? "null",
    ) as Partial<Place> | null;
    return Number.isSafeInteger(place?.top) && Number.isSafeInteger(place?.at)
      ? (place as Place)
      : undefined;
  } catch {
    // Unreadable or refused: the list opens at its start.
    return undefined;
  }
}
let left = readPlace();

/** Where the list was left when the page was loaded: told until the list has
 * been shown once. */
export const placeLeft = (filters: PlanFilters) =>
  left?.filter === JSON.stringify(filters) ? left : undefined;
export const placeShown = () => (left = undefined);

let now: Place | undefined;
export function keepPlace(filters: PlanFilters, top: number, at: number) {
  now = { filter: JSON.stringify(filters), top, at };
}
window.addEventListener("pagehide", () => {
  try {
    if (now) sessionStorage.setItem(storeKey, JSON.stringify(now));
  } catch {
    // Storage refused: a reload opens the list at its start.
  }
});
