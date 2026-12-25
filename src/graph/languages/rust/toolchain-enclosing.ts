// SPDX-License-Identifier: MIT
/**
 * What stands around a place, for spans of source code: any two lie apart or
 * one inside the other. Sorted once, then a search and a climb outwards, so
 * a file of thousands of items costs in proportion to its size.
 */
type Range = { start: number; end: number };

/** The index of the first of these, sorted by start, that starts after `at`. */
export function firstAfter<T>(
  sorted: readonly T[],
  startOf: (item: T) => number,
  at: number,
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (startOf(sorted[mid]!) <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** By place, the items around it, the innermost first. */
export function enclosing<T>(
  items: readonly T[],
  rangeOf: (item: T) => Range,
): (at: number) => T[] {
  const sorted = items
    .map((item) => ({ item, ...rangeOf(item), outer: -1 }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  sorted.forEach((span, i) => {
    let outer = i - 1;
    while (outer >= 0 && sorted[outer]!.end <= span.start)
      outer = sorted[outer]!.outer;
    span.outer = outer;
  });
  return (at) => {
    const around: T[] = [];
    let i = firstAfter(sorted, ({ start }) => start, at) - 1;
    for (; i >= 0; i = sorted[i]!.outer)
      if (at < sorted[i]!.end) around.push(sorted[i]!.item);
    return around;
  };
}
