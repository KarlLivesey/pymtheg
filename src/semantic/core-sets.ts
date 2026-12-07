// SPDX-License-Identifier: MIT
/**
 * The built-in `Set<T>` operations. `Set()` is the empty set where a set
 * type is expected; on a set local `s`, `s.has(x)` is a Bool,
 * `s.insert(x)` and `s.remove(x)` are new sets, and `s.size` is a Nat.
 * Each call records a `builtin:Set…` target that behaviour, contract
 * lowering and scaffolds read, as Map's calls do (core-maps.ts).
 */
import type { Decl, Expr } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import { add, expect, type CheckContext, type Env } from "./core-context.js";
import { errorType, primitive, type Type } from "./core-types.js";

export const setBuiltin = {
  empty: "builtin:Set",
  has: "builtin:Set.has",
  insert: "builtin:Set.insert",
  remove: "builtin:Set.remove",
} as const;
const methods = ["has", "insert", "remove"] as const;

type Typer = (e: Expr, env: Env, expected?: Type) => Type;

/**
 * Type a call that is a set operation, or return undefined when it is not
 * one (an ordinary call). The argument is typed against the element type.
 */
export function setCall(
  ctx: CheckContext,
  e: Extract<Expr, { kind: "call" }>,
  env: Env,
  _owner: Decl,
  expected: Type | undefined,
  type: Typer,
): Type | undefined {
  const record = (t: Type, target: string): Type => {
    ctx.ir.info.set(nodeKey(e.span), { type: t, target, local: null });
    return t;
  };
  if (e.name === "Set" && !ctx.visible.get(e.span.file)?.has("Set")) {
    if (e.args.length)
      add(
        ctx,
        "T004",
        "Set() takes no arguments; add elements with insert",
        e.span,
      );
    if (expected?.kind === "set") return record(expected, setBuiltin.empty);
    add(
      ctx,
      "T001",
      "Set() needs a known Set<T> type here, for example let s: Set<String> = Set();",
      e.span,
    );
    return errorType;
  }
  const dot = e.name.indexOf(".");
  const receiver = dot > 0 ? env.get(e.name.slice(0, dot)) : undefined;
  if (receiver?.type.kind !== "set") return undefined;
  const set = receiver.type,
    method = e.name.slice(dot + 1) as (typeof methods)[number];
  if (!methods.includes(method)) {
    add(
      ctx,
      "T003",
      `A Set has has, insert and remove, and a size; not ${method}`,
      e.span,
    );
    for (const a of e.args) type(a.expr, env);
    return errorType;
  }
  if (e.args.length !== 1)
    add(
      ctx,
      "T004",
      `${method} expects 1 argument, got ${e.args.length}`,
      e.span,
    );
  e.args.forEach((a, i) => {
    const actual = type(a.expr, env, i ? undefined : set.element);
    if (!i) expect(ctx, actual, set.element, a.expr.span);
    if (a.mode !== "value")
      add(ctx, "O001", `${method} takes its argument by value`, a.expr.span);
  });
  return record(method === "has" ? primitive("Bool") : set, setBuiltin[method]);
}
