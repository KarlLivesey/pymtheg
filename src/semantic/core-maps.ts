// SPDX-License-Identifier: MIT
/**
 * The built-in `Map<K, V>` operations. `Map()` is the empty map where a map
 * type is expected; on a map local `m`, `m.get(k)` is `Option<V>`,
 * `m.insert(k, v)` and `m.remove(k)` are new maps, and `m.size` is a Nat.
 * Each call records a `builtin:Map…` target that behaviour, contract
 * lowering and scaffolds read; no declaration backs it.
 */
import type { Decl, Expr } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import { add, expect, type CheckContext, type Env } from "./core-context.js";
import { errorType, widened, type Type } from "./core-types.js";
import { preludeFile } from "./prelude.js";

export const mapBuiltin = {
  empty: "builtin:Map",
  get: "builtin:Map.get",
  insert: "builtin:Map.insert",
  remove: "builtin:Map.remove",
} as const;
const methods = ["get", "insert", "remove"] as const;

type Typer = (e: Expr, env: Env, expected?: Type) => Type;

/** What a method call `x.m(...)` or `x.f.m(...)` is called on. */
export interface MethodReceiver {
  type: Type;
  method: string;
}
/** The receiver of a method call: a field path (typed here, once) or a
 * local; undefined for a call that names no receiver. */
export function methodReceiver(
  e: Extract<Expr, { kind: "call" }>,
  env: Env,
  type: Typer,
): MethodReceiver | undefined {
  if (e.receiver)
    return {
      type: widened(type(e.receiver, env)),
      method: e.name.slice(e.name.lastIndexOf(".") + 1),
    };
  const dot = e.name.indexOf(".");
  const local = dot > 0 ? env.get(e.name.slice(0, dot)) : undefined;
  return local && { type: local.type, method: e.name.slice(dot + 1) };
}

/** The built-in `Option<T>`, which `get` and a channel's `recv` give. */
export function optionOf(ctx: CheckContext, value: Type): Type {
  const option = ctx.ir.declarations.find(
    (d) => d.span.file === preludeFile && d.name === "Option",
  );
  return option ? { kind: "nominal", id: option.id, args: [value] } : errorType;
}

/**
 * Type a call that is a map operation, or return undefined when it is not
 * one (an ordinary call). Arguments are typed against the map's key and
 * value types.
 */
export function mapCall(
  ctx: CheckContext,
  e: Extract<Expr, { kind: "call" }>,
  env: Env,
  owner: Decl,
  expected: Type | undefined,
  type: Typer,
  on: MethodReceiver | undefined,
): Type | undefined {
  const record = (t: Type, target: string): Type => {
    ctx.ir.info.set(nodeKey(e.span), { type: t, target, local: null });
    return t;
  };
  if (e.name === "Map" && !ctx.visible.get(e.span.file)?.has("Map")) {
    if (e.args.length)
      add(
        ctx,
        "T004",
        "Map() takes no arguments; add entries with insert",
        e.span,
      );
    if (expected?.kind === "map") return record(expected, mapBuiltin.empty);
    add(
      ctx,
      "T001",
      "Map() needs a known Map<K, V> type here, for example let m: Map<String, Nat> = Map();",
      e.span,
    );
    return errorType;
  }
  if (on?.type.kind !== "map") return undefined;
  const map = on.type,
    method = on.method as (typeof methods)[number];
  if (!methods.includes(method)) {
    add(
      ctx,
      "T003",
      `A Map has get, insert and remove, and a size; not ${method}`,
      e.span,
    );
    for (const a of e.args) type(a.expr, env);
    return errorType;
  }
  const wanted = method === "insert" ? [map.key, map.value] : [map.key];
  if (e.args.length !== wanted.length)
    add(
      ctx,
      "T004",
      `${method} expects ${wanted.length} argument${wanted.length === 1 ? "" : "s"}, got ${e.args.length}`,
      e.span,
    );
  e.args.forEach((a, i) => {
    const want = wanted[i];
    const actual = type(a.expr, env, want);
    if (want) expect(ctx, actual, want, a.expr.span);
    if (a.mode !== "value")
      add(ctx, "O001", `${method} takes its arguments by value`, a.expr.span);
  });
  return record(
    method === "get" ? optionOf(ctx, map.value) : map,
    mapBuiltin[method],
  );
}
