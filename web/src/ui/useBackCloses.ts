// SPDX-License-Identifier: MIT
// What lies over the page and is no place of its own: Back closes it, and one
// is where one was. The address, and whoever follows it, hears nothing of it.
import { useEffect, useEffectEvent } from "react";

/** Before those who follow the address (useAddress.ts). */
const first = { capture: true };
const unheard = (event: PopStateEvent) => event.stopImmediatePropagation();
function backUnheard() {
  window.addEventListener("popstate", unheard, { ...first, once: true });
  history.back();
}
/** An entry that something open over the page had. */
const isOver = () => !!(history.state as { isOver?: boolean } | null)?.isOver;
/** What an entry keeps of that when its address is written anew. */
export const overMark = () => (isOver() ? { isOver: true } : {});

/** What was open is gone after a reload, and Forward does not open it again:
 * one goes on to the place it lay over. */
export function leaveEmptySteps() {
  if (isOver()) backUnheard();
  window.addEventListener(
    "popstate",
    (event) => {
      if (!isOver()) return;
      unheard(event);
      backUnheard();
    },
    first,
  );
}

/** For something that is mounted only while it is open. */
export function useBackCloses(onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    try {
      history.pushState(
        { ...(history.state as object | null), isOver: true },
        "",
        location.href,
      );
    } catch {
      // A browser can refuse steps that follow each other too fast: then Back
      // leaves the page, as it did before.
      return;
    }
    let isBehind = false;
    const went = (event: PopStateEvent) => {
      unheard(event);
      isBehind = true;
      close();
    };
    window.addEventListener("popstate", went, first);
    return () => {
      window.removeEventListener("popstate", went, first);
      // Closed otherwise: its step goes with it.
      if (!isBehind) backUnheard();
    };
  }, []);
}
