// SPDX-License-Identifier: MIT
/** A line of a file is known by its words: where it stands now is looked up
 * by them, and never guessed. */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { isFileError } from "../shared/file-errors.js";

/** A file of the project as it is now; none where it cannot be read, or where
 * a link leads out of the project. */
export function projectText(root: string, path: string): string | undefined {
  try {
    const file = realpathSync(join(root, path));
    return file.startsWith(realpathSync(root) + sep) && statSync(file).isFile()
      ? readFileSync(file, "utf8")
      : undefined;
  } catch (error) {
    if (isFileError(error)) return undefined;
    throw error;
  }
}
const linesOf = (text: string) => text.split(/\r?\n/);
/** What of a line is kept to know it by. Of a long one it is the beginning,
 * which another line can have as well (`isCut`). */
const kept = 500;
const wordsOf = (line: string) => line.trim().slice(0, kept);
export const isCut = (words: string) => words.length >= kept;

export const lineCount = (text: string) => linesOf(text).length;
export const wordsAt = (text: string, line: number) =>
  wordsOf(linesOf(text)[line - 1] ?? "");
/** A place in a file, by the words of its line. */
export interface WordsIn {
  path: string;
  words: string | undefined;
}
export interface FoundWords {
  /** The lines, from 1, that have these words now, or begin so. */
  lines: number[];
  /** Of one line alone: it, with those beside it. */
  around: { line: number; text: string }[];
}
/** What was found of these places. Each file is read once, and let go before
 * the next: only what was asked for is kept. */
export function lookUp(
  root: string,
  places: readonly WordsIn[],
): (path: string) => ReadonlyMap<string, FoundWords> | undefined {
  const files = new Map<string, Map<string, FoundWords> | undefined>();
  const wanted = new Map<string, Set<string>>();
  for (const { path, words } of places) {
    const those = wanted.get(path) ?? new Set();
    wanted.set(path, those);
    if (words !== undefined) those.add(words);
  }
  for (const [path, those] of wanted) {
    const text = projectText(root, path);
    files.set(path, text === undefined ? undefined : findIn(text, those));
  }
  return (path) => files.get(path);
}
function findIn(text: string, wanted: ReadonlySet<string>) {
  const found = new Map<string, FoundWords>();
  for (const words of wanted) found.set(words, { lines: [], around: [] });
  if (!wanted.size) return found;
  const lines = linesOf(text);
  for (const [index, line] of lines.entries())
    found.get(wordsOf(line))?.lines.push(index + 1);
  for (const one of found.values())
    if (one.lines.length === 1) one.around = linesAround(lines, one.lines[0]!);
  return found;
}
/** A line with those beside it. */
const linesAround = (lines: readonly string[], line: number, beside = 1) => {
  const from = Math.max(0, line - 1 - beside);
  // Kept lines must not hold on to the whole file through sliced strings.
  return structuredClone(
    lines
      .slice(from, line + beside)
      .map((text, index) => ({ line: from + index + 1, text })),
  );
};
