// SPDX-License-Identifier: MIT
import { textPage, textPageCharacters } from "../../src/shared/text-pages";

export type DocumentMatch = { start: number; end: number };

/** Use the same case conversion as document search, but highlight the
 * original characters even when lowercasing expands one of them. */
export function documentMatch(
  text: string,
  query: string,
): DocumentMatch | null {
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  const at = lower.indexOf(needle);
  if (at < 0) return null;
  const end = at + needle.length;
  if (lower.length === text.length) return { start: at, end };

  let original = 0;
  let folded = 0;
  let start = 0;
  for (const character of text) {
    if (folded <= at) start = original;
    folded += character.toLowerCase().length;
    original += character.length;
    if (folded >= end) return { start, end: original };
  }
  return null;
}

/** If the page would divide the match, end just before it. Back and
 * forward then show the same contiguous pages as the jump. */
export function sourcePage(
  text: string,
  offset: number,
  match?: DocumentMatch,
) {
  const limit =
    match && offset < match.start && offset + textPageCharacters < match.end
      ? Math.min(textPageCharacters, match.start - offset)
      : textPageCharacters;
  return textPage(text, offset, limit);
}

export function offsetsToMatch(text: string, match: DocumentMatch) {
  const offsets = [0];
  let offset = 0;
  while (offset < match.start) {
    const { nextOffset } = sourcePage(text, offset, match);
    if (nextOffset === null || nextOffset > match.start) break;
    offsets.push(nextOffset);
    offset = nextOffset;
  }
  return offsets;
}
