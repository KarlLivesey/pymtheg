// SPDX-License-Identifier: MIT
/**
 * The size of a list or String value an expression gives: a list's `count`,
 * a String's `length` in code points. A `let` or assignment records it as the
 * fact of `name.count` or `name.length`, so a position in a literal list or
 * String, or in one built by joining or slicing known ones, is shown in range.
 */
import { nodeKey, type Expr } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import { typeKey } from "../semantic/core-types.js";
import { stringBuiltin } from "../semantic/core-strings.js";
import { pathKey, type Fact, type Facts } from "./facts-core.js";
import { fact } from "./facts-evaluate.js";

type Size = "count" | "length";
const natural: Fact = { kind: "integer", min: 0n, max: null };
const exact = (n: number): Fact => ({
  kind: "integer",
  min: BigInt(n),
  max: BigInt(n),
});

/** The size field and fact of the value `e` gives, or null when it is
 * neither a list nor a String. */
export function sizeFact(
  ir: ProjectIR,
  e: Expr,
  env: Facts,
): { field: Size; fact: Fact } | null {
  const type = ir.info.get(nodeKey(e.span))?.type;
  const field: Size | null =
    type?.kind === "list"
      ? "count"
      : type && typeKey(type) === "String"
        ? "length"
        : null;
  return field && { field, fact: measure(ir, e, env, field) };
}

function measure(ir: ProjectIR, e: Expr, env: Facts, field: Size): Fact {
  if (e.kind === "list") return exact(e.items.length);
  if (e.kind === "literal" && typeof e.value === "string")
    return exact([...e.value].length);
  const path = pathKey(e);
  if (path !== undefined) {
    const known = env.get(`${path}.${field}`);
    return known?.kind === "integer"
      ? { kind: "integer", min: known.min, max: known.max }
      : natural;
  }
  // A join: the two sizes added.
  if (e.kind === "binary" && e.op === "+") {
    const a = measure(ir, e.left, env, field),
      b = measure(ir, e.right, env, field);
    if (a.kind !== "integer" || b.kind !== "integer") return natural;
    return {
      kind: "integer",
      min: a.min !== null && b.min !== null ? a.min + b.min : 0n,
      max: a.max !== null && b.max !== null ? a.max + b.max : null,
    };
  }
  // A slice that ran is `to - from` long, its bounds defaulting to the ends.
  const dot = e.kind === "call" ? e.name.indexOf(".") : -1;
  const bounds =
    e.kind === "slice"
      ? { base: e.base, from: e.from, to: e.to }
      : e.kind === "call" &&
          dot > 0 &&
          e.args.length === 2 &&
          ir.info.get(nodeKey(e.span))?.target === stringBuiltin.slice
        ? {
            base: { kind: "name", name: e.name.slice(0, dot), span: e.span },
            from: e.args[0]!.expr,
            to: e.args[1]!.expr,
          }
        : null;
  if (!bounds) return natural;
  const span = e.span;
  const length: Expr = {
    kind: "binary",
    op: "-",
    left: bounds.to ?? {
      kind: "field",
      base: bounds.base as Expr,
      name: field,
      span,
    },
    right: bounds.from ?? { kind: "literal", value: 0n, span },
    span,
  };
  const known = fact(ir, length, env);
  return known.kind === "integer"
    ? {
        kind: "integer",
        min: known.min !== null && known.min > 0n ? known.min : 0n,
        max: known.max,
      }
    : natural;
}
