// SPDX-License-Identifier: MIT
/** Built-in Map values: entries sorted by key, so equal maps are one state. */
import { keyOrder, keyPosition, valueKey } from "./value-identity.js";
import { mapBuiltin } from "../semantic/core-maps.js";
import type { Value } from "./values.js";

export type MapValue = { map: [Value, Value][] };
/** A value in the form inputs accept: a map becomes its [key, value]
 * pairs and a set its elements, so an output can be given back as an
 * input. */
export function inputForm(v: Value): unknown {
  if (Array.isArray(v)) return v.map(inputForm);
  if (!v || typeof v !== "object") return v;
  if ("map" in v) return v.map.map(([k, x]) => [inputForm(k), inputForm(x)]);
  if ("set" in v) return v.set.map(inputForm);
  if ("tag" in v)
    return { tag: v.tag, value: v.value === null ? null : inputForm(v.value) };
  if ("fields" in v)
    return {
      ...v,
      fields: Object.fromEntries(
        Object.entries(v.fields).map(([k, x]) => [k, inputForm(x)]),
      ),
    };
  return v;
}
export const isMap = (v: Value): v is MapValue =>
  !!v && typeof v === "object" && !Array.isArray(v) && "map" in v;

/** A map from entries; a later entry for the same key replaces an earlier one. */
export function mapOf(entries: [Value, Value][]): MapValue {
  const byKey = new Map<string, [Value, Value]>();
  for (const [k, v] of entries) byKey.set(valueKey(k), [k, v]);
  return { map: [...byKey.values()].sort((a, b) => keyOrder(a[0], b[0])) };
}

/** Evaluate a built-in map call, or undefined when `target` is not one. */
export function mapCall(
  target: string,
  receiver: Value | undefined,
  args: Value[],
): Value | undefined {
  if (target === mapBuiltin.empty) return { map: [] };
  if (!Object.values(mapBuiltin).includes(target as never)) return undefined;
  if (!receiver || !isMap(receiver)) throw Error("Map operation needs a map");
  const key = args[0]!,
    entries = receiver.map;
  const { index, found } = keyPosition(entries, key, ([k]) => k);
  switch (target) {
    case mapBuiltin.get:
      return found
        ? { tag: "Some", value: entries[index]![1] }
        : { tag: "None", value: null };
    case mapBuiltin.insert:
      return { map: entries.toSpliced(index, found ? 1 : 0, [key, args[1]!]) };
    default:
      return { map: entries.toSpliced(index, found ? 1 : 0) };
  }
}
