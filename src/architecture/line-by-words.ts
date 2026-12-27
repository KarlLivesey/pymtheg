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
/** The lines, from 1, that have these words now, or begin so. */
export const linesWith = (text: string, words: string) =>
  linesOf(text).flatMap((line, index) =>
    wordsOf(line) === words ? [index + 1] : [],
  );
/** A line with those beside it. */
export const linesAround = (text: string, line: number, beside = 1) =>
  linesOf(text)
    .map((words, index) => ({ line: index + 1, text: words }))
    .slice(Math.max(0, line - 1 - beside), line + beside);
