// SPDX-License-Identifier: MIT
// This tab's private session token. It comes in the address Studio is started
// with, is taken out of it at once, and is kept for this tab's reload.
const storeKey = "pymtheg-session";

/** The page's address as it was opened, read before the token is taken out
 * of it: only readAddress reads it, which leaves the token out. */
export const openingHash = location.hash;

const tokenIn = (hash: string) =>
  new URLSearchParams(hash.slice(1)).get("token");

/** Where the browser refuses storage the token lasts as long as the page. */
function keep(said: string): boolean {
  try {
    sessionStorage.setItem(storeKey, said);
    return true;
  } catch {
    return false;
  }
}
function kept(): string {
  try {
    return sessionStorage.getItem(storeKey) ?? "";
  } catch {
    return "";
  }
}

function takeOpening(): string {
  const said = tokenIn(openingHash);
  if (said) {
    keep(said);
    history.replaceState(null, "", location.pathname);
  }
  // An address that names none (`#token=`) leaves the one this tab has.
  return said || kept();
}
/** Empty in a tab that was opened without one. */
export const session = takeOpening();

/** For a tab whose session has ended: calls `notify` when the address of
 * another start of Studio is opened in it, which changes only what is after the
 * `#`. The token does not stay in the address; `enter` starts the page anew
 * with it. */
export function onNewSession(notify: (enter: () => void) => void): () => void {
  // Read from the event: the page may have put its own address there already.
  const look = ({ newURL }: HashChangeEvent) => {
    const said = tokenIn(new URL(newURL).hash);
    if (!said) return;
    if (tokenIn(location.hash))
      history.replaceState(history.state, "", location.pathname);
    if (said === session) return;
    notify(() => {
      // Not kept, it goes along in the address, as at the first start.
      if (!keep(said)) history.replaceState(null, "", `#token=${said}`);
      location.reload();
    });
  };
  window.addEventListener("hashchange", look);
  return () => window.removeEventListener("hashchange", look);
}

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
