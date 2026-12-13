// SPDX-License-Identifier: MIT
/** Built-in Set values: distinct elements in key order, so equal sets are one state. */
import { setBuiltin } from "../semantic/core-sets.js";
import { keyOrder, keyPosition } from "./value-identity.js";
import type { Value } from "./values.js";

export type SetValue = { set: Value[] };
export const isSet = (v: Value): v is SetValue =>
  !!v && typeof v === "object" && !Array.isArray(v) && "set" in v;

/** Only scalar values can be set elements. */
export function setOf(elements: Value[]): SetValue {
  return { set: [...new Set(elements)].sort(keyOrder) };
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
  const element = args[0]!,
    elements = receiver.set;
  const { index, found } = keyPosition(elements, element, (x) => x);
  switch (target) {
    case setBuiltin.has:
      return found;
    case setBuiltin.insert:
      return found ? receiver : { set: elements.toSpliced(index, 0, element) };
    default:
      return found ? { set: elements.toSpliced(index, 1) } : receiver;
  }
}
