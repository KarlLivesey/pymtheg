// SPDX-License-Identifier: MIT
import { textPage, textPageCharacters } from "../../src/shared/text-pages";

import type { DocumentMatch } from "../../src/shared/document-search";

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
