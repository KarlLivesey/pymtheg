// SPDX-License-Identifier: MIT
export type Scalar = bigint | boolean | string | null;
/** Integer division or remainder with a zero divisor. */
export class DivisionByZero extends Error {
  constructor(readonly op: "/" | "%") {
    super(`Division by zero in ${op}`);
  }
}
export function unary(op: string, v: Scalar): Scalar {
  if (op === "!" && typeof v === "boolean") return !v;
  if (op === "-" && typeof v === "bigint") return -v;
  throw Error(`Invalid unary operand ${op}`);
}
/** Code-point order, as Rust and Go compare strings. */
export function compareText(a: string, b: string): number {
  const x = [...a],
    y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}
export function binary(op: string, a: Scalar, b: Scalar): Scalar {
  switch (op) {
    case "==":
      return a === b;
    case "!=":
      return a !== b;
    case "&&":
      if (typeof a === "boolean" && typeof b === "boolean") return a && b;
      break;
    case "||":
      if (typeof a === "boolean" && typeof b === "boolean") return a || b;
      break;
    case "+":
      if (typeof a === "bigint" && typeof b === "bigint") return a + b;
      if (typeof a === "string" && typeof b === "string") return a + b;
      break;
    case "-":
      if (typeof a === "bigint" && typeof b === "bigint") return a - b;
      break;
    case "*":
      if (typeof a === "bigint" && typeof b === "bigint") return a * b;
      break;
    // Integer division truncates toward zero and the remainder takes the
    // dividend's sign, as in Rust, Go and TypeScript integer code.
    case "/":
    case "%":
      if (typeof a === "bigint" && typeof b === "bigint") {
        if (b === 0n) throw new DivisionByZero(op);
        return op === "/" ? a / b : a % b;
      }
      break;
    // Shifts of a Nat: times or floor-divided by a power of two.
    case "<<":
    case ">>":
      if (typeof a === "bigint" && typeof b === "bigint" && a >= 0n && b >= 0n)
        return op === "<<" ? a << b : a >> b;
      break;
    case "<":
      if (typeof a === "bigint" && typeof b === "bigint") return a < b;
      if (typeof a === "string" && typeof b === "string")
        return compareText(a, b) < 0;
      break;
    case "<=":
      if (typeof a === "bigint" && typeof b === "bigint") return a <= b;
      if (typeof a === "string" && typeof b === "string")
        return compareText(a, b) <= 0;
      break;
    case ">":
      if (typeof a === "bigint" && typeof b === "bigint") return a > b;
      if (typeof a === "string" && typeof b === "string")
        return compareText(a, b) > 0;
      break;
    case ">=":
      if (typeof a === "bigint" && typeof b === "bigint") return a >= b;
      if (typeof a === "string" && typeof b === "string")
        return compareText(a, b) >= 0;
      break;
  }
  throw Error(`Invalid operands for ${op}`);
}
/** Binary operators the shared scalar evaluator (and so the built-in engine) accepts. */
export const scalarBinaryOperators: ReadonlySet<string> = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "&&",
  "||",
]);
