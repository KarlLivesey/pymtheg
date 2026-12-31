// SPDX-License-Identifier: MIT
import { useEffect } from "react";

/** How many of those that are open are at something. */
let atWork = 0;
/** Whether a dialog has to stay until what it does is done. Whoever closes one
 * asks here: its cross, a press beside it, and Back. */
export const isDialogHeld = () => atWork > 0;

/** A dialog stays until what it does is done. Escape is taken at the key,
 * wherever the focus is, before anybody else hears of it: the `cancel` it
 * sends the second time cannot be prevented. What it gives back closes the
 * dialog for everything else in it that does: a button, a press beside it. */
export function useStaysOpen(isDoing: boolean, onClose: () => void) {
  useEffect(() => {
    if (!isDoing) return;
    atWork++;
    const hold = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("keydown", hold, true);
    return () => {
      atWork--;
      document.removeEventListener("keydown", hold, true);
    };
  }, [isDoing]);
  return {
    close: () => {
      if (!isDialogHeld()) onClose();
    },
    /** Why a button that closes it waits (`reason`). */
    waits: isDoing ? "Not before this is done" : undefined,
  };
}
