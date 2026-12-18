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
