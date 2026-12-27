// SPDX-License-Identifier: MIT
// Where one is in the plan's list, kept for this tab's reload: the page then
// opens at the same line of the same filter.
import { keepInTab, readFromTab } from "../tab-store";
import type { PlanFilters } from "./usePlanList";

interface Place {
  filter: string;
  /** The line at the top, and the one that Tab comes to. */
  top: number;
  at: number;
}
function readPlace(): Place | undefined {
  const place = readFromTab("plan-place") as Partial<Place> | null;
  return Number.isSafeInteger(place?.top) && Number.isSafeInteger(place?.at)
    ? (place as Place)
    : undefined;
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
  if (now) keepInTab("plan-place", now);
});
