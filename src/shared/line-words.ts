// SPDX-License-Identifier: MIT
/** A line of a file is known by its words, for the server and Studio's page
 * alike. Where it stands now is looked up by them, and never guessed. */
/** What of a line is kept to know it by. Of a long one it is the beginning,
 * which another line can have as well (`isCut`). */
const kept = 500;
export const wordsOf = (line: string) => line.trim().slice(0, kept);
export const isCut = (words: string) => words.length >= kept;

/** For each of these words the lines, from 1, that have them, in one pass. */
export function linesOfWords(
  lines: Iterable<string>,
  wanted: Iterable<string>,
): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const words of wanted) found.set(words, []);
  let line = 0;
  for (const text of lines) found.get((line++, wordsOf(text)))?.push(line);
  return found;
}
