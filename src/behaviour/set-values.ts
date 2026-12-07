// SPDX-License-Identifier: MIT
/** Built-in Set values: distinct elements in key order, so equal sets are one state. */
import { json } from "../shared/identity.js";
import { setBuiltin } from "../semantic/core-sets.js";
import { keyOrder } from "./map-values.js";
import type { Value } from "./values.js";

export type SetValue = { set: Value[] };
export const isSet = (v: Value): v is SetValue =>
  !!v && typeof v === "object" && !Array.isArray(v) && "set" in v;

/** A set of the given elements, each kept once. */
export function setOf(elements: Value[]): SetValue {
  const byKey = new Map<string, Value>();
  for (const x of elements) byKey.set(json(x), x);
  return { set: [...byKey.values()].sort(keyOrder) };
}

/** Evaluate a built-in set call, or undefined when `target` is not one. */
export function setCall(
  target: string,
  receiver: Value | undefined,
  args: Value[],
): Value | undefined {
  if (target === setBuiltin.empty) return { set: [] };
  if (!Object.values(setBuiltin).includes(target as never)) return undefined;
  if (!receiver || !isSet(receiver)) throw Error("Set operation needs a set");
  const key = json(args[0] ?? null);
  switch (target) {
    case setBuiltin.has:
      return receiver.set.some((x) => json(x) === key);
    case setBuiltin.insert:
      return setOf([...receiver.set, args[0]!]);
    default:
      return { set: receiver.set.filter((x) => json(x) !== key) };
  }
}
