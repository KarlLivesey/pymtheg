// SPDX-License-Identifier: MIT
import { textPage, textPageCharacters } from "./text-pages.js";

export type DocumentMatch = { start: number; end: number };

// Count UTF-16 units in bounded pieces without splitting surrogate pairs.
// Context can change the lowercase form of a sigma but not its length.
function lowercaseLength(text: string, start: number, end: number) {
  let length = 0;
  while (start < end) {
    const piece = textPage(
      text,
      start,
      Math.min(end - start, textPageCharacters),
    ).text;
    length += piece.toLowerCase().length;
    start += piece.length;
  }
  return length;
}

/** Locate the original characters even when lowercasing expands one of
 * them. Only map offsets for matches that will actually be displayed. */
export function originalMatch(
  text: string,
  lower: string,
  at: number,
  length: number,
): DocumentMatch | null {
  if (at < 0) return null;
  const end = at + length;
  if (lower.length === text.length) return { start: at, end };

  // Lowercasing can expand characters. Even if all the extra units came
  // before this match, it cannot begin earlier than this original offset.
  let original = Math.max(0, at - (lower.length - text.length));
  if (original > 0 && /[\uDC00-\uDFFF]/.test(text[original]!)) original--;
  // Measure from the nearer end, then map only the remaining characters.
  let folded =
    original <= text.length / 2
      ? lowercaseLength(text, 0, original)
      : lower.length - lowercaseLength(text, original, text.length);
  let start = original;
  for (const character of text.slice(original)) {
    if (folded <= at) start = original;
    folded += character.toLowerCase().length;
    original += character.length;
    if (folded >= end) return { start, end: original };
  }
  return null;
}

/** Keep navigation offsets in the lowercased text. Only the highlighted
 * range uses original offsets, which can differ after case expansion. */
export function documentMatch(
  text: string,
  query: string,
  position?: { lower: string; at: number },
) {
  const lower = position?.lower ?? text.toLowerCase();
  const needle = query.toLowerCase();
  const at = position?.at ?? lower.indexOf(needle);
  const match = originalMatch(text, lower, at, needle.length);
  if (!match) return null;
  return {
    ...match,
    query,
    lower,
    previous: at > 0 ? lower.lastIndexOf(needle, at - 1) : -1,
    next: lower.indexOf(needle, at + 1),
  };
}
