// SPDX-License-Identifier: MIT
/**
 * The built-in String operations. On a String local `s`, `s.startsWith(t)`,
 * `s.endsWith(t)` and `s.contains(t)` are Bools, and `s.slice(from, to)` is
 * the String of the code points from `from` up to `to`, each clamped to the
 * length (empty when `from >= to`), counted as `s.length` counts them.
 * Each call records a `builtin:String…` target that behaviour, contract
 * lowering and scaffolds read, as Map's calls do (core-maps.ts).
 */
import type { Decl, Expr } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import { add, expect, type CheckContext, type Env } from "./core-context.js";
import { errorType, primitive, typeKey, type Type } from "./core-types.js";

export const stringBuiltin = {
  startsWith: "builtin:String.startsWith",
  endsWith: "builtin:String.endsWith",
  contains: "builtin:String.contains",
  slice: "builtin:String.slice",
} as const;
type Method = keyof typeof stringBuiltin;

type Typer = (e: Expr, env: Env, expected?: Type) => Type;

/**
 * Type a call that is a String operation, or return undefined when it is not
 * one (an ordinary call). The tests take a String, slice two Nats.
 */
export function stringCall(
  ctx: CheckContext,
  e: Extract<Expr, { kind: "call" }>,
  env: Env,
  _owner: Decl,
  type: Typer,
): Type | undefined {
  const dot = e.name.indexOf(".");
  const receiver = dot > 0 ? env.get(e.name.slice(0, dot)) : undefined;
  if (!receiver || typeKey(receiver.type) !== "String") return undefined;
  const method = e.name.slice(dot + 1);
  if (!Object.hasOwn(stringBuiltin, method)) {
    add(
      ctx,
      "T003",
      `A String has startsWith, endsWith, contains and slice, and a length; not ${method}`,
      e.span,
    );
    for (const a of e.args) type(a.expr, env);
    return errorType;
  }
  const slice = method === "slice",
    want = slice ? primitive("Nat") : primitive("String"),
    arity = slice ? 2 : 1;
  if (e.args.length !== arity)
    add(
      ctx,
      "T004",
      `${method} expects ${arity} argument${arity > 1 ? "s" : ""}, got ${e.args.length}`,
      e.span,
    );
  for (const a of e.args) {
    expect(ctx, type(a.expr, env, want), want, a.expr.span);
    if (a.mode !== "value")
      add(ctx, "O001", `${method} takes its argument by value`, a.expr.span);
  }
  const t = slice ? primitive("String") : primitive("Bool");
  ctx.ir.info.set(nodeKey(e.span), {
    type: t,
    target: stringBuiltin[method as Method],
    local: null,
  });
  return t;
}
