// SPDX-License-Identifier: MIT
import type { StudioFile, StudioRun } from "./protocol.js";
export function mergeRun(
  records: StudioRun[],
  incoming: StudioRun,
): StudioRun[] {
  const current = records.find((r) => r.id === incoming.id);
  if (current && current.sequence >= incoming.sequence) return records;
  return [incoming, ...records.filter((r) => r.id !== incoming.id)].slice(
    0,
    10,
  );
}

export function sameStudioFile(a: StudioFile, b: StudioFile) {
  return (
    a.path === b.path &&
    a.hash === b.hash &&
    a.text === b.text &&
    a.exists === b.exists &&
    a.loaded === b.loaded
  );
}

/** A save arrives both as a disk event and as a response, in either order.
 * Only the response has a precondition (null when creating a file). */
export function mergeSavedFile(
  files: StudioFile[],
  saved: StudioFile,
  expectedHash?: string | null,
): StudioFile[] {
  const known = files.find((file) => file.path === saved.path);
  if (known) {
    // A late response must not replace a newer disk event.
    if (
      expectedHash !== undefined &&
      known.hash !== expectedHash &&
      known.hash !== saved.hash
    )
      return files;
    if (sameStudioFile(known, saved)) return files;
  }
  const next = files.filter((file) => file.path !== saved.path);
  // Preserve the existing order for distinct paths that collate equally.
  if (expectedHash === undefined) next.unshift(saved);
  else next.push(saved);
  return next.sort((a, b) => a.path.localeCompare(b.path));
}
