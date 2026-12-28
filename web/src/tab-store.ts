// SPDX-License-Identifier: MIT
// What this tab keeps over a reload and is of one project: what was typed and
// not sent, where one was, what was opened last. Studio can be started for
// another project at the same address, which a tab takes for the same place.
// So all of it goes through here and is kept by the project the page came for:
// another one sees nothing of it.

/** Which project the page is of. The page comes with it (server.ts), so it is
 * known before anything is read; without it nothing is kept. */
export const { project } = document.documentElement.dataset;
const keyOf = (name: string) => `pymtheg-${name} ${project}`;

/** What was kept by that name, as it was then; null where there is nothing. */
export function readFromTab(name: string): unknown {
  try {
    return project
      ? JSON.parse(sessionStorage.getItem(keyOf(name)) ?? "null")
      : null;
  } catch {
    // Unreadable or refused: it begins anew.
    return null;
  }
}
/** Keeps a value; null takes it away. False where the browser refuses it. */
export function keepInTab(name: string, value: unknown) {
  if (!project) return false;
  try {
    if (value === null) sessionStorage.removeItem(keyOf(name));
    else sessionStorage.setItem(keyOf(name), JSON.stringify(value));
    return true;
  } catch {
    // Storage refused: it holds until the page is left.
    return false;
  }
}
