// SPDX-License-Identifier: MIT
/** The words of records and of code, and which of the one are found in the
 * other: by generic rules alone, with no list of words. */

/** Words shorter than this are not compared. */
const shortest = 3;
/** Two words that only begin alike (tab and tabs, normalize and normalized)
 * match from this length on: a shorter beginning says little. */
const shortestBeginning = 4;
/** A word that only begins like the record's word counts this much. */
const beginningFactor = 0.7;

/** A word's singular: `families` is `family`, `records` is `record`
 * (`class`, `status` and `analysis` keep their s). Other endings (ranking,
 * normalized) are left to the beginnings. */
function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 3 && /[^su]s$/.test(word) && !word.endsWith("is"))
    return word.slice(0, -1);
  return word;
}

/** The words of a text: split at camelCase and snake_case boundaries and at
 * anything that is not a letter or digit, lower-cased and singular. */
export function wordsOf(text: string): string[] {
  return text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => [...word].length >= shortest)
    .map(singular);
}

/** The compound identifiers a text names: camelCase, PascalCase with
 * more than one word, or snake_case; plain words are not names. */
export function namedIn(text: string): Set<string> {
  const names = new Set<string>();
  for (const [token] of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu))
    if (/\p{Ll}\p{Lu}|[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(token)) names.add(token);
  return names;
}

/** What of `words` a text has: how often each, a word that only begins alike
 * at its factor; and how many words the text has in all. */
export interface WordCount {
  found: ReadonlyMap<string, number>;
  /** Each of those as the text has it: `post` where `postal` is wanted. */
  as: ReadonlyMap<string, string>;
  length: number;
}
/** What `wordsOf` divides no further than itself: letters, digits, `_`, `$`,
 * and all that is not ASCII, which it takes apart where it must. */
const runs = /[\w$\u0080-\uffff]+/g;
/** Identifiers remembered with what they hold: a program repeats them. */
const remembered = 50_000;

/** Counts `words` in texts. */
export function wordCounter(words: Iterable<string>) {
  const beginnings = new Map<string, string[]>();
  const wanted = new Set(words);
  let longest = 0;
  for (const word of wanted) {
    const letters = [...word];
    longest = Math.max(longest, letters.length);
    for (let n = shortestBeginning; n < letters.length; n++) {
      const beginning = letters.slice(0, n).join("");
      const longer = beginnings.get(beginning);
      if (longer) longer.push(word);
      else beginnings.set(beginning, [word]);
    }
  }
  /** The wanted words one word of code is, or begins alike with. */
  const matches = (token: string) => {
    const found: [string, number][] = [];
    if (wanted.has(token)) found.push([token, 1]);
    // No beginning longer than the longest wanted word can be one: data
    // written into the code is a single word of any length.
    const letters = [...token.slice(0, 2 * (longest + 1))];
    if (letters.length < shortestBeginning) return found;
    for (const word of beginnings.get(token) ?? [])
      found.push([word, beginningFactor]);
    const end = Math.min(letters.length, longest + 1);
    for (let n = shortestBeginning; n < end; n++) {
      const beginning = letters.slice(0, n).join("");
      if (wanted.has(beginning)) found.push([beginning, beginningFactor]);
    }
    return found;
  };
  type Held = {
    length: number;
    found: [word: string, factor: number, as: string][];
  };
  const known = new Map<string, Held>();
  const heldIn = (identifier: string): Held => {
    let held = known.get(identifier);
    if (!held) {
      const own = wordsOf(identifier);
      held = {
        length: own.length,
        found: own.flatMap((token) =>
          matches(token).map(([word, factor]): Held["found"][number] => [
            word,
            factor,
            token,
          ]),
        ),
      };
      if (known.size >= remembered) known.clear();
      known.set(identifier, held);
    }
    return held;
  };
  return (texts: Iterable<string>): WordCount => {
    const found = new Map<string, number>();
    const as = new Map<string, string>();
    let length = 0;
    for (const text of texts)
      for (const identifier of text.match(runs) ?? []) {
        const held = heldIn(identifier);
        length += held.length;
        for (const [word, factor, token] of held.found) {
          found.set(word, (found.get(word) ?? 0) + factor);
          // The word itself, where the text has that too.
          if (token === word || !as.has(word)) as.set(word, token);
        }
      }
    return { found, as, length };
  };
}
