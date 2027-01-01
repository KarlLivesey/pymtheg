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

/** It goes on, or a newer one took its place before it had ended. */
export const isUnfinished = (run: StudioRun | null) =>
  run?.status === "running" || run?.status === "superseded";

/** It was stopped before there was anything to tell. */
export const leftNothing = (run: StudioRun | null) =>
  run?.status === "cancelled" && !run.report;

/** Whose result is asked for. */
export interface RunChoice {
  run: string;
  /** Somebody chose that run, and no file was opened or checked since. */
  isPicked?: boolean;
  /** The file that was opened or checked last. */
  of?: string | undefined;
}
/** The run whose result is shown: the one that was picked, which can be of
 * another file whose findings lead here; else one of the file that was opened
 * or checked last, or none. Nobody is told of a file what was found in another. */
export function chosenRun(
  runs: readonly StudioRun[],
  { run, isPicked, of }: RunChoice,
): StudioRun | null {
  const chosen = runs.find(({ id }) => id === run);
  if (chosen && (isPicked || chosen.request.file === of)) return chosen;
  const own = runs.filter(
    ({ request }) => request.file === of && request.clientId !== "imported",
  );
  return (
    own.find(
      (one) => one.status === "running" || (one.report && !isUnfinished(one)),
    ) ??
    own[0] ??
    null
  );
}

/** The run that is looked at: while the chosen one goes on, its report is only
 * a part, and one that was stopped may have none. Then the last that ended with
 * one stays, if it is of the same file; where another file was looked at in
 * between, the newest of this one that is kept. */
export function runToShow(
  run: StudioRun | null,
  last: StudioRun | null,
  runs: readonly StudioRun[] = [],
): StudioRun | null {
  if (!run || !(isUnfinished(run) || leftNothing(run))) return run;
  const { file } = run.request;
  if (last?.report && last.request.file === file) return last;
  return (
    runs.find(
      (one) =>
        one.report &&
        one.request.file === file &&
        one.request.clientId !== "imported" &&
        !isUnfinished(one),
    ) ?? run
  );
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
