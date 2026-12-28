// SPDX-License-Identifier: MIT
// What lies over the page and is no place of its own: Back closes it, and one
// is where one was. The address, and whoever follows it, hears nothing of it.
import { useEffect, useEffectEvent } from "react";

const unheard = (event: PopStateEvent) => event.stopImmediatePropagation();
/** Before those who follow the address (useAddress.ts). */
const first = { capture: true };

/** For something that is mounted only while it is open. */
export function useBackCloses(onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    try {
      history.pushState(history.state, "", location.href);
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
      if (isBehind) return;
      // Closed otherwise: its step goes with it.
      window.addEventListener("popstate", unheard, { ...first, once: true });
      history.back();
    };
  }, []);
}
