// SPDX-License-Identifier: MIT
// The browser's history and Studio, both ways: what the browser asks for (at
// the start, by Back and Forward, or an address typed) goes to the views as
// an ask, and what the views show is reported back as the address.
import { useEffect, useRef, useState } from "react";
import { isStep, readAddress, writeAddress, type Address } from "./address";
import { openingHash } from "./api";

const lastKey = "pymtheg-view";
function keepLast(hash: string) {
  try {
    sessionStorage.setItem(lastKey, hash);
  } catch {
    // Storage refused: the address keeps it.
  }
}
/** The address the page was opened on, else the last one of this tab. */
function openingAddress(): Address {
  const here = readAddress(openingHash);
  if (here) return here;
  let last: string | null = null;
  try {
    last = sessionStorage.getItem(lastKey);
  } catch {
    // Storage refused: the page opens on Home.
  }
  return (last && readAddress(last)) || { view: "home" };
}
const opened = openingAddress();
// At once: a reload before anything is shown comes back to the same place.
keepLast(writeAddress(opened));

export interface Ask {
  address: Address;
  /** What the entry kept beside its address. */
  more: unknown;
  /** Each ask has its own; the page's opening is 0. */
  count: number;
}

/** One entry of the browser's history. */
interface Entry {
  /** Its name, for where it was scrolled to. */
  key?: string;
  /** The address before it, when it was a step from there. */
  from?: string;
  more?: unknown;
}
const entry = () => (history.state ?? {}) as Entry;
export const entryKey = () => entry().key ?? "";

export function useAddress() {
  const [ask, setAsk] = useState<Ask>(() => ({
    address: opened,
    more: entry().more,
    count: 0,
  }));
  // The first report after an ask settles its address. It is no step.
  const settling = useRef(true);
  // Closing an editor goes back over its own entry: the views are there.
  const closing = useRef(false);
  useEffect(() => {
    const asked = () => {
      if (closing.current) {
        closing.current = false;
        return;
      }
      settling.current = true;
      setAsk((old) => ({
        address: readAddress(location.hash) ?? { view: "home" },
        more: entry().more,
        count: old.count + 1,
      }));
    };
    window.addEventListener("popstate", asked);
    return () => window.removeEventListener("popstate", asked);
  }, []);
  const [report] = useState(() => (address: Address, more?: unknown) => {
    const hash = writeAddress(address);
    keepLast(hash);
    const before = readAddress(location.hash);
    const step = !settling.current && isStep(before, address);
    settling.current = false;
    const { key, from } = entry();
    if (step && before?.edit && !address.edit && from === hash) {
      closing.current = true;
      history.back();
      return;
    }
    const url = location.pathname + location.search + hash;
    try {
      // A closed editor is no place to come back to: what follows it takes
      // its entry.
      if (step && !(before?.edit && !address.edit))
        history.pushState(
          { key: crypto.randomUUID(), from: location.hash, more },
          "",
          url,
        );
      else
        history.replaceState(
          { key: key ?? crypto.randomUUID(), from, more },
          "",
          url,
        );
    } catch {
      // A browser can refuse history writes that follow each other too fast.
    }
  });
  /** Says at once where one goes; the view there then settles it. */
  const [announce] = useState(() => (address: Address, more?: unknown) => {
    report(address, more);
    settling.current = true;
  });
  /** Opens what an address names, as if it had been followed: a step of its
   * own, shown by the same way as Back and a typed address. */
  const [open] = useState(() => (address: Address) => {
    const url = location.pathname + location.search + writeAddress(address);
    try {
      history.pushState(
        { key: crypto.randomUUID(), from: location.hash },
        "",
        url,
      );
    } catch {
      // Refused as too fast: it is opened, without a step of its own.
    }
    settling.current = true;
    setAsk((old) => ({ address, more: undefined, count: old.count + 1 }));
  });
  return { ask, report, announce, open };
}
