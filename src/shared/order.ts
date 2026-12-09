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

/** Whether `sortedJson(a) === sortedJson(b)`, found without writing either
 * when both are plain JSON data (strings, booleans, null, finite numbers,
 * plain arrays and objects); any other value is compared as that text. */
export const sameSortedJson = (a: unknown, b: unknown): boolean =>
  plainEqual(a, b) ?? sortedJson(a) === sortedJson(b);
/** A value's kind as `plainEqual` compares it; undefined for one whose
 * text needs `JSON.stringify`'s own rules (undefined, a function, a
 * non-finite number, a class instance or a `toJSON`). */
function jsonKind(v: unknown) {
  if (v === null) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? "number" : undefined;
  if (typeof v === "string" || typeof v === "boolean") return typeof v;
  if (typeof v !== "object") return undefined;
  const proto: unknown = Object.getPrototypeOf(v);
  if (Array.isArray(v)) return proto === Array.prototype ? "array" : undefined;
  return (proto === Object.prototype || proto === null) &&
    typeof (v as { toJSON?: unknown }).toJSON !== "function"
    ? "object"
    : undefined;
}
/** Whether an object holds a value its text leaves out or rewrites. */
const holdsUnplain = (o: Record<string, unknown>) =>
  Object.values(o).some((v) => jsonKind(v) === undefined);
/** Equal or not as `sortedJson` texts; undefined when that needs the texts
 * (a value `jsonKind` leaves to `JSON.stringify`). */
function plainEqual(a: unknown, b: unknown): boolean | undefined {
  const ka = jsonKind(a),
    kb = jsonKind(b);
  if (!ka || !kb) return undefined;
  if (ka !== kb) return false;
  if (ka === "array") {
    const x = a as unknown[],
      y = b as unknown[];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) {
      const same = plainEqual(x[i], y[i]);
      if (same !== true) return same;
    }
    return true;
  }
  if (ka !== "object") return a === b;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  // Different keys: different texts, unless a value the text leaves out
  // makes up the difference.
  const differentKeys = () =>
    holdsUnplain(x) || holdsUnplain(y) ? undefined : false;
  if (keys.length !== Object.keys(y).length) return differentKeys();
  for (const key of keys) {
    if (!Object.hasOwn(y, key)) return differentKeys();
    const same = plainEqual(x[key], y[key]);
    if (same !== true) return same;
  }
  return true;
}
