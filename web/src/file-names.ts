// SPDX-License-Identifier: MIT
// What a file is called after what it is about.
const signs = new Intl.Segmenter(undefined, { granularity: "grapheme" }),
  longest = 80,
  /** A disk keeps names of 255 bytes: with room for "-999", and for the longer
   * one that a file is first written under (src/reporting/publish.ts). */
  mostBytes = 200,
  bytesOf = new TextEncoder();

/** What somebody wrote, or nothing where it has no letter and no number. */
export const wordsIn = (written: string) =>
  /[\p{L}\p{N}]/u.test(written) ? written.trim() : "";

/** "How we deliver" is how-we-deliver.md, or -2 where that is here, in whatever
 * letters: Delivery.md and delivery.md are one file on many machines. Nothing
 * said gives `otherwise`. */
export function fileNamed(
  about: string,
  taken: Iterable<string>,
  extension: string,
  otherwise: string,
): string {
  const words = about.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-"),
    cut = wholeSigns(words, mostBytes - extension.length),
    name = cut.replace(/^-|-$/g, "") || otherwise,
    here = new Set(Array.from(taken, (path) => path.toLowerCase()));
  let path = name + extension;
  for (let i = 2; here.has(path.toLowerCase()); i++)
    path = `${name}-${i}${extension}`;
  return path;
}

/** So many whole signs of it as a name can have, by their number and size. */
function wholeSigns(words: string, most: number) {
  let cut = "",
    count = 0,
    size = 0;
  for (const { segment } of signs.segment(words)) {
    size += bytesOf.encode(segment).length;
    if (++count > longest || size > most) break;
    cut += segment;
  }
  return cut;
}
