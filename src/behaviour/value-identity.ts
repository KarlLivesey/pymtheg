// SPDX-License-Identifier: MIT
import type { Value } from "./values.js";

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
      if (Array.isArray(v)) {
        const list: unknown[] = ["l"];
        for (const item of v) list.push(canonical(item));
        return list;
      }
      // Sort only the names. Skip absent properties as JSON does.
      const fields = v as Record<string, unknown>;
      const entries: [string, unknown][] = [];
      for (const name of Object.keys(fields).sort()) {
        const value = fields[name];
        if (value !== undefined) entries.push([name, canonical(value)]);
      }
      return ["o", entries];
    }
    default:
      throw Error(`No value identity for ${typeof v}`);
  }
}

/** Key order: integers numerically, other scalars by their JSON text. */
export function keyOrder(a: Value, b: Value): number {
  if (a === b) return 0;
  if (typeof a === "bigint" && typeof b === "bigint") return a < b ? -1 : 1;
  const left = valueKey(a),
    right = valueKey(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The key's position, or where to insert it to keep the collection sorted. */
export function keyPosition<T>(
  entries: readonly T[],
  key: Value,
  keyOf: (entry: T) => Value,
) {
  let low = 0,
    high = entries.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const order = keyOrder(keyOf(entries[mid]!), key);
    if (order === 0) return { index: mid, found: true };
    if (order < 0) low = mid + 1;
    else high = mid;
  }
  return { index: low, found: false };
}
