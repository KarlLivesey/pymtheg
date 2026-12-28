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
/** Keeps what somebody wrote. Photos make room for it. */
export function keepWordsInTab(name: string, value: unknown) {
  while (!keepInTab(name, value)) {
    const photos = namesInTab().find(isOfPhotos);
    if (photos === undefined || !keepInTab(photos, null)) return false;
  }
  return true;
}
/** Photos have the room that is left, and nothing goes for them. Where there
 * is none, those kept before go too: they are others now. */
const nameOfPhotos = (of: string) => `photos ${of}`,
  isOfPhotos = (name: string) => name.startsWith(nameOfPhotos(""));
export const readPhotosFromTab = (of: string) => readFromTab(nameOfPhotos(of));
export function keepPhotosInTab(of: string, photos: readonly unknown[] = []) {
  const name = nameOfPhotos(of);
  if (!keepInTab(name, photos.length ? photos : null)) keepInTab(name, null);
}
/** Whether a reload has them. */
export const hasPhotosInTab = (of: string) =>
  namesInTab().includes(nameOfPhotos(of));

function namesInTab(): string[] {
  try {
    const [before, after] = keyOf("\n").split("\n") as [string, string];
    return project
      ? Object.keys(sessionStorage)
          .filter((key) => key.startsWith(before) && key.endsWith(after))
          .map((key) => key.slice(before.length, -after.length))
      : [];
  } catch {
    return [];
  }
}
