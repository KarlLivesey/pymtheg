// SPDX-License-Identifier: MIT
// The name of whoever is here, asked for where Git has none: one for the
// whole of Studio. Whatever is said or done here goes by it.
import { useSyncExternalStore } from "react";

const nameKey = "pymtheg-your-name";
function read() {
  try {
    return localStorage.getItem(nameKey)?.trim() ?? "";
  } catch {
    return "";
  }
}
let name = read();
const readers = new Set<() => void>();
const follow = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};
export const useYourName = () => useSyncExternalStore(follow, () => name);
export function setYourName(next: string) {
  name = next.trim();
  try {
    localStorage.setItem(nameKey, name);
  } catch {
    // Storage refused: it is asked for again after a reload.
  }
  for (const reader of readers) reader();
}
/** The part of a request that says who looks, where Git does not. */
export const asYou = (name: string) =>
  name ? `&by=${encodeURIComponent(name)}` : "";
