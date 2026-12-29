// SPDX-License-Identifier: MIT
// The keys that work everywhere: G and a letter for a place, / for the
// filter or the search, A to ask, ? for the list of keys. Never while someone types, and never with
// a dialog open.
import { useEffect, useEffectEvent } from "react";
import type { Place } from "./address";
import { isApple } from "./ui/keys";
import { toFilter, toSearch } from "./plan/to-filter";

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
  ["Say something, also while you type", "Ctrl / ⌘ ."],
  ["Say something", "F"],
  ["Ask", "A"],
  ["Filter what is shown, or search", "/"],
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
  onSay,
}: {
  /** A dialog is open: its own keys count. */
  blocked: boolean;
  onGo: (place: Place) => void;
  onKeys: () => void;
  onSay: (as: "feedback" | "question") => void;
}) {
  const go = useEffectEvent(onGo);
  const keys = useEffectEvent(onKeys);
  const say = useEffectEvent(onSay);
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
      } else if (key === "A" || key === "F") {
        event.preventDefault();
        say(key === "A" ? "question" : "feedback");
      } else if (key === "/") {
        event.preventDefault();
        if (toFilter()) (document.activeElement as HTMLInputElement).select();
        // A place without one of its own has the search over everything.
        else toSearch();
      }
    };
    document.addEventListener("keydown", press);
    return () => {
      stop();
      document.removeEventListener("keydown", press);
    };
  }, [blocked]);
  // Also from inside a text: it goes before what the text does with a key.
  useEffect(() => {
    if (blocked) return;
    const press = (event: KeyboardEvent) => {
      if (event.key !== "." || event.altKey || event.isComposing) return;
      if (event.metaKey !== isApple || event.ctrlKey === isApple) return;
      event.preventDefault();
      event.stopPropagation();
      say("feedback");
    };
    document.addEventListener("keydown", press, true);
    return () => document.removeEventListener("keydown", press, true);
  }, [blocked]);
}
