// SPDX-License-Identifier: MIT
// Whether a name says the same as what is being written. The words are those
// that records and code are compared by (code-words.ts); how much one says is
// told by how many records of this plan have it in their name.
import { wordCounter, wordsOf } from "../../../src/architecture/code-words";

/** The words of a text that are looked for, the longest first. */
export const askedOf = (text: string, most: number): string[] =>
  [...new Set(wordsOf(text))]
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
    .slice(0, most);

/** One that stands in many names tells little of any. */
const weight = (inNames: number) => 1 / Math.log2(2 + Math.max(0, inNames - 1));
/** So much of what a name says has to be in the text too. A text can say more
 * than a name does, so nothing is asked the other way. */
const enough = 0.45;

/** The names that say much of what the text says, the closest first. */
export function alikeTo<T extends { name: string }>(
  text: string,
  records: readonly T[],
  /** How many names each word was found in. */
  inNames: ReadonlyMap<string, number>,
): T[] {
  const wanted = new Set(wordsOf(text)),
    count = wordCounter(wanted);
  // Of the words nobody asked for, how many of these names have them.
  const among = new Map<string, number>();
  for (const { name } of records)
    for (const word of new Set(wordsOf(name)))
      among.set(word, (among.get(word) ?? 0) + 1);
  const weightOf = (word: string) =>
    weight(inNames.get(word) ?? among.get(word) ?? 1);
  return records
    .flatMap((record) => {
      const { found, as } = count([record.name]);
      // One word in common is no likeness, unless it is all there is.
      const own = new Set(wordsOf(record.name)),
        shared = new Set(as.values());
      if (shared.size < Math.min(2, own.size)) return [];
      let same = 0;
      for (const [word, times] of found)
        same += Math.min(1, times) * weightOf(word);
      const other = [...own]
        .filter((word) => !shared.has(word))
        .reduce((sum, word) => sum + weightOf(word), 0);
      const missing = [...wanted]
        .filter((word) => !found.has(word))
        .reduce((sum, word) => sum + weightOf(word), 0);
      const ofName = same / (same + other),
        ofText = same / (same + missing);
      return ofName >= enough ? [{ record, share: ofName + ofText }] : [];
    })
    .sort((a, b) => b.share - a.share)
    .map(({ record }) => record);
}
