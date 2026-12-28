// SPDX-License-Identifier: MIT
import { useEffect } from "react";

/** A dialog stays until what it does is done: Escape is held meanwhile. It is
 * taken at the key, wherever the focus is, before anybody else hears of it:
 * the `cancel` it sends the second time cannot be prevented. What closes the
 * dialog by a press waits by its `reason`. */
export function useStaysOpen(isDoing: boolean) {
  useEffect(() => {
    if (!isDoing) return;
    const hold = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("keydown", hold, true);
    return () => document.removeEventListener("keydown", hold, true);
  }, [isDoing]);
}
