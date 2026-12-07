// SPDX-License-Identifier: MIT
/** Built-in String operations, on code points as `s.length` counts them. */
import { stringBuiltin } from "../semantic/core-strings.js";
import type { Value } from "./values.js";

/** A slice outside its String; evaluation reports it as an `index` violation. */
export class OutOfRange extends Error {}
/** Evaluate a built-in String call, or undefined when `target` is not one. */
export function stringCall(
  target: string,
  receiver: Value | undefined,
  args: Value[],
): Value | undefined {
  if (!Object.values(stringBuiltin).includes(target as never)) return undefined;
  if (typeof receiver !== "string")
    throw Error("String operation needs a String");
  const [a, b] = args,
    text = () => {
      if (typeof a !== "string") throw Error("String operation needs a String");
      return a;
    };
  switch (target) {
    case stringBuiltin.startsWith:
      return receiver.startsWith(text());
    case stringBuiltin.endsWith:
      return receiver.endsWith(text());
    case stringBuiltin.contains:
      return receiver.includes(text());
    default: {
      // Bounds outside the String fail, as a list slice's do.
      const points = [...receiver];
      if (typeof a !== "bigint" || typeof b !== "bigint")
        throw Error("String slice bounds must be Nat");
      if (a < 0n || a > b || b > BigInt(points.length))
        throw new OutOfRange(
          `Slice ${a}..${b} is outside a String of ${points.length}`,
        );
      return points.slice(Number(a), Number(b)).join("");
    }
  }
}
