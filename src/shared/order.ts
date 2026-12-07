// SPDX-License-Identifier: MIT
/** Code-unit ordering for identities and wire formats; independent of host locale. */
export const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * JSON with object keys sorted (recursively; array order kept), so two key
 * orders of one value give the same text: for structural equality and
 * content hashes. Key order is meaning only where a format says so: the
 * value's top-level fields named in `ordered` keep their own key order as
 * written (their values are still sorted within).
 */
export const sortedJson = (
  value: unknown,
  ordered: readonly string[] = [],
): string => JSON.stringify(sortedValue(value, new Set(ordered)));
function sortedValue(v: unknown, ordered?: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => sortedValue(x));
  if (!v || typeof v !== "object") return v;
  const entries = Object.entries(v).map(
    ([key, x]) =>
      [key, ordered?.has(key) ? writtenOrder(x) : sortedValue(x)] as const,
  );
  return Object.fromEntries(entries.sort(([a], [b]) => compareText(a, b)));
}
/** An object's own keys as written; its values sorted as usual. */
function writtenOrder(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return sortedValue(v);
  return Object.fromEntries(
    Object.entries(v).map(([key, x]) => [key, sortedValue(x)]),
  );
}
