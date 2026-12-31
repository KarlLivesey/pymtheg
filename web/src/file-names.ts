// SPDX-License-Identifier: MIT
// What a file is called after what it is about.
const signs = new Intl.Segmenter(undefined, { granularity: "grapheme" }),
  longest = 80;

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
    cut = Array.from(signs.segment(words), ({ segment }) => segment)
      .slice(0, longest)
      .join(""),
    name = cut.replace(/^-|-$/g, "") || otherwise,
    here = new Set(Array.from(taken, (path) => path.toLowerCase()));
  let path = name + extension;
  for (let i = 2; here.has(path.toLowerCase()); i++)
    path = `${name}-${i}${extension}`;
  return path;
}
