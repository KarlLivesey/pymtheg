// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from "react";

// Share the single-column breakpoint between the workspace actions and filters.
const narrow = window.matchMedia("(max-width: 700px)");
function subscribe(notify: () => void) {
  narrow.addEventListener("change", notify);
  return () => narrow.removeEventListener("change", notify);
}

export function useCompactArchitecture() {
  return useSyncExternalStore(subscribe, () => narrow.matches);
}
