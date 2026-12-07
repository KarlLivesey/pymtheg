// SPDX-License-Identifier: MIT
/** Built-in String operations, on code points as `s.length` counts them. */
import { stringBuiltin } from "../semantic/core-strings.js";
import type { Value } from "./values.js";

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
      // Both ends clamp to the length; a Nat past it is the end.
      const points = [...receiver],
        end = (n: Value) =>
          Number(
            typeof n === "bigint" && n < points.length ? n : points.length,
          );
      return points.slice(end(a ?? 0n), end(b ?? 0n)).join("");
    }
  }
}
