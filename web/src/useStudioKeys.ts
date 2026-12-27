// SPDX-License-Identifier: MIT
// The keys that work everywhere: G and a letter for a place, / for the
// filter, A to ask, ? for the list of keys. Never while someone types, and never with
// a dialog open.
import { useEffect, useEffectEvent } from "react";
import type { Place } from "./address";

export const placeKeys: Record<Place, string> = {
  home: "H",
  plan: "P",
  documents: "D",
  designs: "E",
  code: "C",
};

/** Every key, as the list of keys and the guide show them. */
export const keyList: readonly (readonly [what: string, keys: string])[] = [
  ["Search everything", "Ctrl / ⌘ K"],
  ["Go to Home", "G H"],
  ["Go to Plan", "G P"],
  ["Go to Documents", "G D"],
  ["Go to Designs", "G E"],
  ["Go to Code", "G C"],
  ["Ask", "A"],
  ["Filter what is shown", "/"],
  ["This list", "?"],
  ["Take back what was just done", "Ctrl / ⌘ Z"],
  ["Check current file", "Ctrl / ⌘ Enter"],
  ["Save", "Ctrl / ⌘ S"],
  ["Completion", "Ctrl / ⌘ Space"],
];

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches(
      "textarea, select, input:not([type=checkbox], [type=radio])",
    ));

export function useStudioKeys({
  blocked,
  onGo,
  onKeys,
  onAsk,
}: {
  /** A dialog is open: its own keys count. */
  blocked: boolean;
  onGo: (place: Place) => void;
  onKeys: () => void;
  onAsk: () => void;
}) {
  const go = useEffectEvent(onGo);
  const keys = useEffectEvent(onKeys);
  const ask = useEffectEvent(onAsk);
  useEffect(() => {
    if (blocked) return;
    // G waits this long for its letter.
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(waiting);
      waiting = undefined;
    };
    const press = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing ||
        isTyping(event.target) ||
        document.querySelector("dialog[open], [role=menu]")
      )
        return stop();
      const key = event.key.toUpperCase();
      if (waiting !== undefined) {
        stop();
        const place = (Object.keys(placeKeys) as Place[]).find(
          (name) => placeKeys[name] === key,
        );
        if (place) {
          event.preventDefault();
          go(place);
        }
      } else if (key === "G") waiting = setTimeout(stop, 1500);
      else if (key === "?") {
        event.preventDefault();
        keys();
      } else if (key === "A") {
        event.preventDefault();
        ask();
      } else if (key === "/") {
        const filter = [
          ...document.querySelectorAll<HTMLInputElement>("[data-filter]"),
        ].find((input) => input.getClientRects().length);
        if (!filter) return;
        event.preventDefault();
        filter.focus();
        filter.select();
      }
    };
    document.addEventListener("keydown", press);
    return () => {
      stop();
      document.removeEventListener("keydown", press);
    };
  }, [blocked]);
}
