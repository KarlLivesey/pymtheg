// SPDX-License-Identifier: MIT
// "Check as I edit": a check of its own a moment after the last key, while it
// is on. The choice is kept in this browser.
import { useEffect, useEffectEvent, useState } from "react";

const key = "pymtheg.check-as-i-edit";
function kept() {
  try {
    return localStorage.getItem(key) === "on";
  } catch {
    // Storage refused: it is off until someone turns it on.
    return false;
  }
}

export function useCheckAsIEdit({
  revision,
  unchecked,
  check,
}: {
  /** Another number after each edit. */
  revision: number;
  /** Names the edit that no check was asked for yet; null when there is none,
   * or when another text is looked at. */
  unchecked: () => string | null;
  check: () => void;
}) {
  const [isOn, setOn] = useState(kept);
  const edit = useEffectEvent(unchecked);
  const run = useEffectEvent(check);
  useEffect(() => {
    const waiting = isOn && edit();
    if (!waiting) return;
    // Asked again when the time is up: a check may have been started
    // meanwhile, or another file or snapshot opened.
    const timer = setTimeout(() => {
      if (edit() === waiting) run();
    }, 300);
    return () => clearTimeout(timer);
  }, [revision, isOn]);
  return {
    isOn,
    /** For now only, as a new design does. */
    turnOn: () => setOn(true),
    choose: (on: boolean) => {
      setOn(on);
      try {
        localStorage.setItem(key, on ? "on" : "off");
      } catch {
        // It still holds until the page is left.
      }
    },
  };
}
