// SPDX-License-Identifier: MIT
import type { Report } from "../reporting/report.js";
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

/** What is shown of a run: while it goes on, its report is only a part, and
 * the last one that ended stays, if it is of the same file. */
export function reportToShow(
  run: StudioRun | null,
  last: { report: Report | null; file: string | undefined },
): Report | null {
  if (run?.status !== "running") return run?.report ?? null;
  return last.file === run.request.file ? last.report : null;
}

/** It is there, and its text is known. */
export const hasText = (file: StudioFile | undefined): file is StudioFile =>
  !!file && file.loaded !== false && file.exists !== false;

/** What is known of one file from two answers, whichever came first. */
function newest(one: StudioFile, other: StudioFile): StudioFile {
  const [old, last] = one.seen > other.seen ? [other, one] : [one, other];
  // Listed later without its text, and not written since: the text is known.
  return last.loaded === false &&
    last.stamp !== undefined &&
    last.stamp === old.stamp &&
    hasText(old)
    ? { ...old, seen: last.seen }
    : last;
}

/** What is known of the files after `told`, from whatever answer or event, in
 * whatever order they came. The one place that decides it. */
export function filesAfter(
  known: readonly StudioFile[],
  told: readonly StudioFile[],
): StudioFile[] {
  const files = new Map(known.map((file) => [file.path, file]));
  for (const file of told) {
    const before = files.get(file.path);
    files.set(file.path, before ? newest(before, file) : file);
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}
