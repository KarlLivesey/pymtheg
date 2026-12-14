// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import { unary, binary, type Scalar } from "./operators.js";

type Call = Extract<Expr, { kind: "call" }>;

export function isScalarCall(e: Call): boolean {
  return (e.name === "min" || e.name === "max") && e.args.length === 2;
}

/** Lower built-in arguments in the same scope as the surrounding expression.
 * Leave unsupported calls intact for the source diagnostic in preflight. */
export function mapScalarCall(e: Call, transform: (arg: Expr) => Expr): Call {
  if (!isScalarCall(e)) return e;
  return {
    ...e,
    args: e.args.map((arg) => ({ ...arg, expr: transform(arg.expr) })),
  };
}

/** Shared exact scalar expression semantics for constant checks and source
 * replay. One implementation: it runs the compiled form. */
export function evaluateScalar(e: Expr, state: Record<string, Scalar>): Scalar {
  return compileScalar(e)(state);
}
/** Scalar expression semantics compiled once into a closure, for repeated
 * evaluation (the exhaustive search evaluates each guard, update and
 * invariant in every state). Errors are raised when evaluated, not when
 * compiled. */
export function compileScalar(
  e: Expr,
): (state: Record<string, Scalar>) => Scalar {
  switch (e.kind) {
    case "literal": {
      const value = e.value;
      return () => value;
    }
    case "name": {
      const name = e.name;
      return (state) => {
        if (!Object.hasOwn(state, name))
          throw Error(`Missing source state ${name}`);
        return state[name]!;
      };
    }
    case "unary": {
      const op = e.op,
        inner = compileScalar(e.expr);
      return (state) => unary(op, inner(state));
    }
    case "binary": {
      const op = e.op,
        left = compileScalar(e.left),
        right = compileScalar(e.right);
      if (op === "&&")
        return (state) => {
          const a = left(state);
          return a === false ? false : binary(op, a, right(state));
        };
      if (op === "||")
        return (state) => {
          const a = left(state);
          return a === true ? true : binary(op, a, right(state));
        };
      return (state) => binary(op, left(state), right(state));
    }
    case "call": {
      // Machine built-ins `min(a, b)` and `max(a, b)`.
      const name = e.name,
        supported = isScalarCall(e),
        args = e.args.map((x) => compileScalar(x.expr));
      return (state) => {
        const [a, b] = args.map((arg) => arg(state));
        if (supported && typeof a === "bigint" && typeof b === "bigint")
          return (name === "min") === a < b ? a : b;
        throw Error(`Unsupported behavioural call ${name}`);
      };
    }
    default: {
      const kind = e.kind;
      return () => {
        throw Error(`Unsupported behavioural expression ${kind}`);
      };
    }
  }
}
