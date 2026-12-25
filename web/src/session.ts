// SPDX-License-Identifier: MIT
// This tab's private session token. It comes in the address Studio is started
// with, is taken out of it at once, and is kept for this tab's reload.
const storeKey = "pymtheg-session";

/** The page's address as it was opened, read before the token is taken out
 * of it: only readAddress reads it, which leaves the token out. */
export const openingHash = location.hash;

const tokenIn = (hash: string) =>
  new URLSearchParams(hash.slice(1)).get("token");

function takeOpening(): string {
  const said = tokenIn(openingHash);
  if (said) {
    sessionStorage.setItem(storeKey, said);
    history.replaceState(null, "", location.pathname);
  }
  return said ?? sessionStorage.getItem(storeKey) ?? "";
}
/** Empty in a tab that was opened without one. */
export const session = takeOpening();

/** For a tab without a session: the address Studio printed, opened in it,
 * changes only what is after the `#`. The page starts again with it, which
 * takes the token out of the address. */
export function startWhenOpened(): () => void {
  const look = () => {
    if (tokenIn(location.hash)) location.reload();
  };
  look();
  window.addEventListener("hashchange", look);
  return () => window.removeEventListener("hashchange", look);
}
