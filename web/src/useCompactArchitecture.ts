// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from "react";

// Below this the filters of the records do not fit in the row of tools.
const narrow = window.matchMedia("(max-width: 1280px)");
function subscribe(notify: () => void) {
  narrow.addEventListener("change", notify);
  return () => narrow.removeEventListener("change", notify);
}

export function useCompactArchitecture() {
  return useSyncExternalStore(subscribe, () => narrow.matches);
}
