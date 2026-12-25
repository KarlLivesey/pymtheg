// SPDX-License-Identifier: MIT
// This tab's private session token. It comes in the address Studio is started
// with; a tab opened from another one (a link followed into a new tab) asks
// the open ones for it. They hear each other on a channel the browser keeps
// to this origin: the token is in no address, and handing it over stores it
// nowhere. The tab that has it keeps it as the first one does, for its reload.
const storeKey = "pymtheg-session";
const channelName = "pymtheg-session";

/** The page's address as it was opened, read before the token is taken out
 * of it: only readAddress reads it, which leaves the token out. */
export const openingHash = location.hash;

function keep(token: string) {
  try {
    sessionStorage.setItem(storeKey, token);
  } catch {
    // Storage refused: it holds until a reload.
  }
}
function takeOpening(): string {
  const said = new URLSearchParams(location.hash.slice(1)).get("token");
  if (said) {
    keep(said);
    history.replaceState(null, "", location.pathname);
    return said;
  }
  try {
    return sessionStorage.getItem(storeKey) ?? "";
  } catch {
    return "";
  }
}
let session = takeOpening();
export const sessionToken = () => session;

const isToken = (value: unknown): value is { token: string } =>
  typeof value === "object" &&
  value !== null &&
  "token" in value &&
  typeof value.token === "string" &&
  value.token !== "";

/** Asks the other tabs until one answers. Returns how to stop. */
export function askForSession(onSession: () => void): () => void {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isToken(data)) return;
    session = data.token;
    keep(session);
    channel.close();
    onSession();
  };
  channel.postMessage("ask");
  return () => channel.close();
}

/** Answers tabs that ask, and those still asking now. Only for a tab whose
 * own session holds: an ended one is of no use to them. */
export function shareSession(): () => void {
  const channel = new BroadcastChannel(channelName);
  const tell = () => channel.postMessage({ token: session });
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (data === "ask") tell();
  };
  tell();
  return () => channel.close();
}
