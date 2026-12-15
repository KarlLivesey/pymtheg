// SPDX-License-Identifier: MIT
// One search per immutable selection. A query containing the previous one
// cannot bring back excluded rows when matching by substring.
export function narrowingSearch<T, Result extends { rows: T[] }>(
  rows: T[],
  search: (candidates: T[], needle: string) => Result,
) {
  let last: { needle: string; result: Result } | undefined;
  return (needle: string) => {
    if (last?.needle === needle) return last.result;
    const candidates =
      last && needle.includes(last.needle) ? last.result.rows : rows;
    const result = search(candidates, needle);
    last = { needle, result };
    return result;
  };
}
