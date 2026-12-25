// SPDX-License-Identifier: MIT
// How well a thing fits what was typed in the search over everything. The
// server picks the best of each kind by it, the page puts all kinds in one
// order by it.

import { textPage } from "./text-pages.js";

/** What a thing can be found by. */
export interface Findable {
  /** Its ID, its name and the last part of its name. */
  names: readonly string[];
  /** Where it is: the path of a file or document. */
  path?: string | undefined;
  /** What it says. */
  text?: string | undefined;
}

/** Best first: the whole name, its beginning, the beginnings of its words,
 * anywhere in it, in its path as well, only in what it says. */
export const matchRanks = {
  exact: 0,
  prefix: 1,
  words: 2,
  name: 3,
  path: 4,
  text: 5,
} as const;

export const maxSearchLength = 256;

/** The words typed, lower-cased; a record's ID may be given in full. */
export const searchWords = (query: string): string[] =>
  query
    .trim()
    .replace(/^plan:/i, "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

const letter = /[\p{L}\p{N}]/u;
/** Whether `word` begins a word of `name`: after a sign, or a capital after
 * a small letter (`placeOrder`). */
function beginsWord(name: string, lower: string, word: string): boolean {
  for (
    let at = lower.indexOf(word);
    at >= 0;
    at = lower.indexOf(word, at + 1)
  ) {
    const before = name[at - 1];
    if (before === undefined || !letter.test(before)) return true;
    if (/\p{Lu}/u.test(name[at]!) && !/\p{Lu}/u.test(before)) return true;
  }
  return false;
}

/** The rank of `thing` for `words`, or null when it does not match. */
export function matchRank(
  words: readonly string[],
  { names, path = "", text = "" }: Findable,
): number | null {
  if (!words.length) return null;
  const typed = words.join(" "),
    lower = names.map((name) => name.toLowerCase());
  if (lower.includes(typed)) return matchRanks.exact;
  if (lower.some((name) => name.startsWith(typed))) return matchRanks.prefix;
  if (
    words.every((word) =>
      names.some((name, i) => beginsWord(name, lower[i]!, word)),
    )
  )
    return matchRanks.words;
  const inNames = lower.join("\n");
  if (words.every((word) => inNames.includes(word))) return matchRanks.name;
  const withPath = inNames + "\n" + path.toLowerCase();
  if (words.every((word) => withPath.includes(word))) return matchRanks.path;
  const all = withPath + "\n" + text.toLowerCase();
  return words.every((word) => all.includes(word)) ? matchRanks.text : null;
}

/** One line of `text` with the first word found in it in sight. */
export function matchPassage(
  text: string,
  words: readonly string[],
  length = 120,
): string {
  const line = text.replace(/\s+/g, " ").trim(),
    lower = line.toLowerCase();
  const found = words
    .map((word) => lower.indexOf(word))
    .filter((at) => at >= 0);
  const at = found.length ? Math.min(...found) : 0;
  // Just before it: a line in a list shows little of a text.
  const from = at > 24 ? Math.min(at, line.indexOf(" ", at - 16) + 1) : 0;
  const { text: shown, nextOffset } = textPage(line, from, length);
  return (from ? "…" : "") + shown + (nextOffset === null ? "" : "…");
}
