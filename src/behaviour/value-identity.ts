// SPDX-License-Identifier: MIT
/**
 * The one structural identity of behaviour values and of the states that
 * hold them. Two values share a key exactly when they are equal: object
 * properties (record fields, environment bindings) are keyed by name, never
 * by the order they were written in, and every scalar carries its kind, so
 * the integer 1 never meets the string "1". Equality, map keys and state
 * deduplication all use this key.
 */
export function valueKey(v: unknown): string {
  return JSON.stringify(canonical(v));
}

function canonical(v: unknown): unknown {
  switch (typeof v) {
    case "bigint":
      return ["i", v.toString()];
    case "string":
      return ["s", v];
    case "boolean":
      return ["b", v];
    case "number":
      return ["n", v];
    case "undefined":
      return null;
    case "object": {
      if (v === null) return null;
      if (Array.isArray(v)) return ["l", ...v.map(canonical)];
      // Absent properties are skipped, as JSON skips them.
      const entries = Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, canonical(x)]);
      return ["o", entries];
    }
    default:
      throw Error(`No value identity for ${typeof v}`);
  }
}
