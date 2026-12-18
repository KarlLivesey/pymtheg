// SPDX-License-Identifier: MIT
export type DocumentMatch = { start: number; end: number };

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

export function documentMatch(text: string, query: string) {
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  return originalMatch(text, lower, lower.indexOf(needle), needle.length);
}
