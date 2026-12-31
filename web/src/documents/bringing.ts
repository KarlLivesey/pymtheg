// SPDX-License-Identifier: MIT
// What adding documents does, in words. The numbers are those of the import.
import type { Preview } from "./useBringing";

const n = (count: number) => count.toLocaleString("en");
export const documentsOf = (count: number) =>
  `${n(count)} ${count === 1 ? "document" : "documents"}`;
/** What Pymtheg writes for itself is no document of anybody. */
export const ofPeople = (paths: readonly string[]) =>
  paths
    .filter((path) => !path.startsWith(".pymtheg"))
    // part-2 before part-10.
    .toSorted(byNumber.compare);
const byNumber = new Intl.Collator("en", { numeric: true });

export interface Counts {
  added: string[];
  changed: string[];
  removed: string[];
  /** Here already, word for word. */
  same: string[];
  /** Other words here than in the file, and those stay. */
  stay: string[];
  /** Not among the files, but another source has them too. */
  elsewhere: string[];
}
export function countsOf({
  summary,
  unchanged = [],
}: Pick<Preview, "summary" | "unchanged">): Counts {
  return {
    added: ofPeople(summary.added),
    changed: ofPeople(summary.changed),
    removed: ofPeople(summary.removed),
    same: ofPeople(unchanged),
    stay: ofPeople(summary.keptLocal),
    elsewhere: ofPeople(summary.keptShared),
  };
}

/** "Add 10 documents"; "Add 10, replace 1, take out 2". */
export function addWords({ added, changed, removed }: Counts): string {
  const parts = [
    [added, "add"],
    [changed, "replace"],
    [removed, "take out"],
  ] as const;
  const does = parts.filter(([paths]) => paths.length);
  if (does.length === 1)
    return capital(`${does[0]![1]} ${documentsOf(does[0]![0].length)}`);
  return capital(
    does.map(([paths, word]) => `${word} ${n(paths.length)}`).join(", "),
  );
}
export function addedWords({ added, changed, removed }: Counts): string {
  const said = [
    added.length && `${documentsOf(added.length)} added`,
    changed.length && `${n(changed.length)} replaced`,
    removed.length && `${n(removed.length)} taken out`,
  ].filter(Boolean);
  return said.length ? said.join(", ") + "." : "What stays is remembered.";
}
const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);

/** What was found, in one line. */
export function foundWords(
  { added, changed, removed, same }: Counts,
  /** Those of which two versions were found, and how many are undecided. */
  asked: number,
  undecided: number,
  from?: string,
): string {
  if (from !== undefined) {
    const parts = [
      changed.length && `${n(changed.length)} changed`,
      added.length && `${n(added.length)} new`,
      removed.length && `${n(removed.length)} no longer there`,
      undecided && `${n(undecided)} to decide`,
    ].filter(Boolean);
    return `From ${from}, as before: ${parts.join(", ") || "nothing changed"}`;
  }
  const here = same.length + asked;
  if (added.length)
    return (
      `${n(added.length)} new ${added.length === 1 ? "document" : "documents"}` +
      (here
        ? `, and ${n(here)} that ${here === 1 ? "is" : "are"} here already`
        : "")
    );
  return asked
    ? `${documentsOf(here)} that ${here === 1 ? "is" : "are"} here already`
    : `Nothing new: ${same.length === 1 ? "it is" : `all ${n(same.length)} are`} here already`;
}
