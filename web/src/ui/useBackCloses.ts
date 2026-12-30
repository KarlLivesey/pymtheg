// SPDX-License-Identifier: MIT
// What lies over the page and is no place of its own: Back closes it, and one
// is where one was. The address, and whoever follows it, hears nothing of it.
import { useEffect, useEffectEvent } from "react";

interface Entry {
  key?: string;
  isOver?: boolean;
}
const entry = () => history.state as Entry | null;
/** An entry that something open over the page had: a copy of the page's own,
 * with its key. */
const isOver = () => !!entry()?.isOver;
/** What an entry keeps of that when its address is written anew. */
export const overMark = () => (isOver() ? { isOver: true } : {});

/** The place the page shows: the address it last heard of, or wrote. */
let place = "";
export const showsPlace = () => {
  place = location.hash;
};
/** What is open over it, and the entry it lies over. */
let open: { close: () => void; key: string | undefined } | undefined;
/** The entry over the page that is being left, with the address it has by
 * now: the one below it is to have that too. */
let left: { key: string | undefined; address: string } | undefined;
function leaveOver() {
  left = { key: entry()?.key, address: location.hash };
  history.back();
}
/** Whether a step leads to no other place than the page shows. */
function staysHere(): boolean {
  if (open) {
    left = { key: open.key, address: place };
    const { close } = open;
    open = undefined;
    close();
  }
  // What was open is gone after a reload, and Forward does not open it again:
  // one goes on to the place it lay over.
  if (isOver()) {
    leaveOver();
    return true;
  }
  const from = left;
  left = undefined;
  if (!from) return false;
  if (from.key === entry()?.key && from.address !== location.hash)
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search + from.address,
    );
  return location.hash === place;
}
/** Hears every step before those who follow the address, as it is called
 * before any of them listens: on the window the order is that of listening,
 * for those who capture too. */
export function hearStepsFirst() {
  showsPlace();
  if (isOver()) leaveOver();
  window.addEventListener("popstate", (event) => {
    if (staysHere()) event.stopImmediatePropagation();
  });
}

/** For something that is mounted only while it is open, one at a time. */
export function useBackCloses(onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    try {
      history.pushState({ ...entry(), isOver: true }, "", location.href);
    } catch {
      // A browser can refuse steps that follow each other too fast: then Back
      // leaves the page, as it did before.
      return;
    }
    const mine = { close: () => close(), key: entry()?.key };
    open = mine;
    return () => {
      if (open !== mine) return;
      // Closed otherwise: its step goes with it.
      open = undefined;
      if (isOver()) leaveOver();
    };
  }, []);
}
