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
/** More words than this no longer tell things apart. */
const mostWords = 12;

const plainLetters = new Map<string, string>();
/** Letters outside ASCII as they are compared. A text has few different ones:
 * each is worked out once. */
function plainLetter(letters: string): string {
  let plain = plainLetters.get(letters);
  if (plain === undefined) {
    plain = letters
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replaceAll("ß", "ss");
    if (letters.length <= 4 && plainLetters.size < 5000)
      plainLetters.set(letters, plain);
  }
  return plain;
}

/** Text as it is compared: small letters, without accents, in one Unicode
 * form. */
export const plainText = (text: string): string =>
  text.toLowerCase().replace(/[^\0-\x7f]+/g, plainLetter);

/** The words typed; a record's ID may be given in full. */
export const searchWords = (query: string): string[] =>
  plainText(query.trim().replace(/^plan:/i, ""))
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, mostWords);

const letter = /[\p{L}\p{N}]/u;
/** Whether `word` begins a word of `name` (`plain` as compared): after a
 * sign, or a capital after a small letter (`placeOrder`). */
function beginsWord(name: string, plain: string, word: string): boolean {
  // Capitals are told only where both have the same letters.
  const written = name.length === plain.length ? name : plain;
  for (
    let at = plain.indexOf(word);
    at >= 0;
    at = plain.indexOf(word, at + 1)
  ) {
    const before = written[at - 1];
    if (before === undefined || !letter.test(before)) return true;
    if (/\p{Lu}/u.test(written[at]!) && !/\p{Lu}/u.test(before)) return true;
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
    lower = names.map(plainText);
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
  const withPath = inNames + "\n" + plainText(path);
  if (words.every((word) => withPath.includes(word))) return matchRanks.path;
  const all = withPath + "\n" + plainText(text);
  return words.every((word) => all.includes(word)) ? matchRanks.text : null;
}

/** Which letters of `text` belong to one of `words`. */
export function matchedLetters(
  text: string,
  words: readonly string[],
): Uint8Array {
  const on = new Uint8Array(text.length);
  // What is compared, and for each of its letters the one written.
  let plain = "";
  const at: number[] = [];
  let i = 0;
  for (const written of text) {
    const as = plainText(written);
    for (let n = 0; n < as.length; n++) at.push(i);
    plain += as;
    i += written.length;
  }
  at.push(text.length);
  for (const word of words)
    for (
      let from = plain.indexOf(word);
      word && from >= 0;
      from = plain.indexOf(word, from + 1)
    )
      on.fill(1, at[from], at[from + word.length]);
  return on;
}

/** One line of `text` with the first word found in it in sight. */
export function matchPassage(
  text: string,
  words: readonly string[],
  length = 120,
): string {
  const line = text.replace(/\s+/g, " ").trim();
  const at = Math.max(0, matchedLetters(line, words).indexOf(1));
  // Just before it: a line in a list shows little of a text.
  const from = at > 24 ? Math.min(at, line.indexOf(" ", at - 16) + 1) : 0;
  const { text: shown, nextOffset } = textPage(line, from, length);
  return (from ? "…" : "") + shown + (nextOffset === null ? "" : "…");
}
