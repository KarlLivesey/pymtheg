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

/** Whether what is told of a file is news: it was not seen before what is known
 * of it. A list that has only the path tells nothing of the text. */
function isNews(known: StudioFile | undefined, told: StudioFile): boolean {
  if (!known) return true;
  if (told.loaded === false)
    return known.loaded === false || known.exists === false;
  return (told.seen ?? Infinity) >= (known.seen ?? 0);
}

/** What is known of the files after `told`, from whatever answer or event, in
 * whatever order they came. The one place that decides it. */
export function filesAfter(
  known: readonly StudioFile[],
  told: readonly StudioFile[],
): StudioFile[] {
  const files = new Map(known.map((file) => [file.path, file]));
  for (const file of told)
    if (isNews(files.get(file.path), file)) files.set(file.path, file);
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}
