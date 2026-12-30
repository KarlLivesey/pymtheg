// SPDX-License-Identifier: MIT
// The browser's history and Studio, both ways: what the browser asks for (at
// the start, by Back and Forward, or an address typed) goes to the views as
// an ask, and what the views show is reported back as the address.
import { useEffect, useInsertionEffect, useRef, useState } from "react";
import { isStep, readAddress, writeAddress, type Address } from "./address";
import { openingHash } from "./session";
import { keepInTab, project, readFromTab } from "./tab-store";
import { hearStepsFirst, overMark, showsPlace } from "./ui/useBackCloses";

function keepLast(hash: string) {
  keepInTab("view", hash);
}
/** One entry of the browser's history. */
interface Entry {
  /** The project it is of (tab-store.ts): the tab keeps its entries when
   * Studio is started for another one at the same address. */
  project?: string | undefined;
  /** Its name, for where it was scrolled to. */
  key?: string;
  /** The address before it, when it was a step from there. */
  from?: string;
  more?: unknown;
}
const stateNow = () => history.state as Entry | null;
/** An entry of another project: nothing of it is followed. One without a state
 * is an address somebody typed, or opened from elsewhere. */
const isForeign = () => {
  const state = stateNow();
  return state !== null && state.project !== project;
};
const entry = (): Entry => (isForeign() ? {} : (stateNow() ?? {}));
/** Puts an address in the place of the entry there is. */
const putInPlace = (address: Address) =>
  history.replaceState(
    { project, key: crypto.randomUUID() },
    "",
    location.pathname + location.search + writeAddress(address),
  );

/** The address the page was opened on, else the last one of this tab. */
function openingAddress(): Address {
  const here = isForeign() ? null : readAddress(openingHash);
  if (here) return here;
  const last = readFromTab("view");
  return (typeof last === "string" && readAddress(last)) || { view: "home" };
}
const opened = openingAddress();
if (isForeign()) putInPlace(opened);
hearStepsFirst();
// At once: a reload before anything is shown comes back to the same place.
keepLast(writeAddress(opened));

export interface Ask {
  address: Address;
  /** What the entry kept beside its address. */
  more: unknown;
  /** Each ask has its own; the page's opening is 0. */
  count: number;
}

/** Someone went back or forward, or typed an address. A step Studio takes back
 * itself, over what was closed, is none of it. */
export const browsed = "pymtheg-browsed";

export const entryKey = () => entry().key ?? "";
/** Goes on to an entry of its own. */
function step(url: string, more?: unknown) {
  history.pushState(
    { project, key: crypto.randomUUID(), from: location.hash, more },
    "",
    url,
  );
}
/** Where the shown entry was reached from, by a step of its own. */
export const cameFrom = () => readAddress(entry().from ?? "");

/** "done": what the entry was about is over, and this takes its place, or goes
 * back over it. "same": one is where one was, only the window is another; it
 * never goes anywhere. */
export type How = "done" | "same";

export function useAddress() {
  const [ask, setAsk] = useState<Ask>(() => ({
    address: opened,
    more: entry().more,
    count: 0,
  }));
  // Where one is: always what the browser's address says, whoever changed it.
  // The name of the place, its mark in the rail and the title follow it.
  const [here, setHere] = useState(opened);
  // The first report after an ask settles its address. It is no step.
  const settling = useRef(true);
  // Closing an editor goes back over its own entry: the views are there.
  const closing = useRef<string | null>(null);
  // What is shown before that step back has happened: the entry there still is
  // would be the wrong one for it.
  const meanwhile = useRef<(() => void) | null>(null);
  // The browser has asked and the views do not know yet: what they still say
  // is of the place before, and must not be written over the one asked for.
  const asking = useRef(false);
  // Before the views' layout effects: with this commit they know.
  useInsertionEffect(() => {
    asking.current = false;
  }, [ask]);
  useEffect(() => {
    const asked = () => {
      if (isForeign()) putInPlace({ view: "home" });
      showsPlace();
      const address = readAddress(location.hash) ?? { view: "home" as const },
        { more } = entry();
      setHere(address);
      if (closing.current !== null) {
        const hash = closing.current,
          say = meanwhile.current;
        closing.current = meanwhile.current = null;
        // The entry there was rewritten since, with another window: it says what
        // is seen.
        if (location.hash !== hash)
          history.replaceState(
            history.state,
            "",
            location.pathname + location.search + hash,
          );
        showsPlace();
        say?.();
        return;
      }
      window.dispatchEvent(new Event(browsed));
      settling.current = true;
      asking.current = true;
      setAsk((old) => ({
        address,
        more,
        count: old.count + 1,
      }));
    };
    window.addEventListener("popstate", asked);
    return () => window.removeEventListener("popstate", asked);
  }, []);
  const [report] = useState(
    () =>
      function report(address: Address, more?: unknown, how?: How) {
        if (closing.current !== null) {
          meanwhile.current = () => report(address, more, how);
          return;
        }
        const hash = writeAddress(address);
        keepLast(hash);
        setHere(address);
        const before = readAddress(location.hash);
        // What lies over a view, "list" or "list dialog": the last is on top.
        const isOn = (over: string, under: string) =>
          !!over && (!under || over.startsWith(under + " "));
        const wasOver = before?.over ?? "",
          isOver = address.over ?? "",
          isOverClosed = isOn(wasOver, isOver),
          // One thing in place of another is no step.
          isSwapped = !!isOver && !isOverClosed && !isOn(isOver, wasOver);
        // With another window one is where one was, but for what was open over
        // it and has no place there.
        const isSame = how === "same",
          isChange = isStep(before, address) && (!isSame || isOverClosed),
          isNew =
            isChange && !isSame && !settling.current && !(wasOver && isSwapped);
        settling.current = false;
        const { key, from } = entry();
        // The editor, or what lay over a view, was closed, not left open behind
        // another place.
        const closed =
          how === "done" ||
          ((!!before?.edit || isOverClosed) &&
            !address.edit &&
            before?.view === address.view &&
            (from === hash || (before?.show || "") === (address.show || "")));
        // Also where an address asked for it, and it cannot be opened from there.
        if ((isNew || (isChange && isOverClosed)) && closed && from === hash) {
          closing.current = hash;
          history.back();
          return;
        }
        const url = location.pathname + location.search + hash;
        try {
          // A closed editor is no place to come back to: what follows it takes
          // its entry.
          if (isNew && !closed) step(url, more);
          else
            history.replaceState(
              {
                project,
                key: key ?? crypto.randomUUID(),
                from,
                more,
                ...overMark(),
              },
              "",
              url,
            );
        } catch {
          // A browser can refuse history writes that follow each other too fast.
        }
        showsPlace();
      },
  );
  /** What a view says it shows, in the commit that shows it: what scrolls
   * after that belongs to the entry it has now (useScrollMemory). */
  const [said] = useState(
    () => (address: Address, more?: unknown, how?: How) => {
      if (!asking.current) report(address, more, how);
    },
  );
  /** Says at once where one goes; the view there then settles it. */
  const [announce] = useState(
    () => (address: Address, more?: unknown, how?: How) => {
      report(address, more, how);
      settling.current = true;
    },
  );
  /** Opens what an address names, as if it had been followed: a step of its
   * own, shown by the same way as Back and a typed address. */
  const [open] = useState(() => (address: Address) => {
    const hash = writeAddress(address);
    setHere(address);
    try {
      if (hash !== location.hash)
        step(location.pathname + location.search + hash);
    } catch {
      // Refused as too fast: it is opened, without a step of its own.
    }
    showsPlace();
    settling.current = true;
    setAsk((old) => ({
      address,
      more: undefined,
      count: old.count + 1,
    }));
  });
  return { ask, here, report: said, announce, open };
}
