// SPDX-License-Identifier: MIT
/**
 * Flow, rule and machine bodies lowered from the typed IR for scaffold
 * emitters. Every name is already classified (local, variant, callable,
 * machine state), so emitters write target syntax without semantic choices.
 */
import type { Callable, Expr, Machine, Stmt } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import { callable, type ProjectIR, type Type } from "../semantic/core.js";
import type { ContractType } from "./document.js";

export type ContractExpr =
  | { kind: "literal"; value: boolean | string | null }
  | { kind: "integer"; value: string }
  | { kind: "local"; name: string }
  /** A machine's own state variable, read from the current state. */
  | { kind: "state"; name: string }
  | { kind: "field"; base: ContractExpr; name: string }
  | { kind: "count"; base: ContractExpr }
  | { kind: "index"; base: ContractExpr; index: ContractExpr }
  | { kind: "call"; symbolId: string; args: ContractExpr[] }
  | { kind: "variant"; name: string; payload: ContractExpr | null }
  | {
      kind: "record";
      symbolId: string;
      fields: { name: string; value: ContractExpr }[];
    }
  | { kind: "list"; items: ContractExpr[] }
  | { kind: "unary"; op: "!" | "-"; expr: ContractExpr }
  | {
      kind: "binary";
      op: string;
      left: ContractExpr;
      right: ContractExpr;
      /** `==`/`!=` on records, unions or lists compare by value. */
      structural?: true;
    }
  | {
      kind: "quantifier";
      op: "all" | "any";
      binder: string;
      size: ContractExpr;
      body: ContractExpr;
    }
  | { kind: "unknown"; reason: string };
export type ContractStatement =
  | { kind: "let"; name: string; type: ContractType; value: ContractExpr }
  | {
      kind: "call";
      symbolId: string;
      args: ContractExpr[];
      binding: string | null;
      /** The result carries an outcome tag (a union or Result). */
      tagged: boolean;
    }
  | {
      kind: "if";
      test: ContractExpr;
      yes: ContractStatement[];
      no: ContractStatement[];
    }
  | {
      kind: "match";
      value: ContractExpr;
      arms: { tag: string; binding: string | null; body: ContractStatement[] }[];
    }
  | {
      kind: "for";
      name: string;
      over: "count" | "list";
      source: ContractExpr;
      body: ContractStatement[];
    }
  /** Up to `count` attempts; another while the last call's tag is `outcome`. */
  | {
      kind: "retry";
      count: ContractExpr;
      outcome: string;
      body: ContractStatement[];
    }
  | { kind: "return"; value: ContractExpr }
  | { kind: "assert"; value: ContractExpr }
  /** Ownership bookkeeping (own, move, transition) kept as a comment. */
  | { kind: "note"; text: string }
  | { kind: "unknown"; reason: string };
export interface ContractBody {
  statements: ContractStatement[];
  cancel?: ContractStatement[];
}
export interface ContractMachine {
  symbolId: string;
  name: string;
  states: {
    name: string;
    type: "Bool" | "Int" | "Nat";
    /** Element count of indexed state. */
    size?: string;
    init: ContractExpr;
  }[];
  events: {
    name: string;
    params: { name: string; size: string }[];
    guard: ContractExpr;
    updates: { name: string; index?: ContractExpr; value: ContractExpr }[];
  }[];
  invariants: {
    name: string;
    params: { name: string; size: string }[];
    value: ContractExpr;
  }[];
}
export class BodyUnsupported extends Error {}

const tagged = (t: Type | undefined) =>
  t?.kind === "result" || (t?.kind === "nominal" && t.variants !== undefined);

/** Lower a flow body or rule expression; throws BodyUnsupported. */
export function lowerBody(
  ir: ProjectIR,
  d: Callable,
  type: (t: Type) => ContractType,
): ContractBody | undefined {
  const info = (e: { span: Expr["span"] }) => ir.info.get(nodeKey(e.span));
  const expr = (e: Expr): ContractExpr => {
    switch (e.kind) {
      case "literal":
        return typeof e.value === "bigint"
          ? { kind: "integer", value: String(e.value) }
          : { kind: "literal", value: e.value };
      case "name":
        return info(e)?.local
          ? { kind: "local", name: e.name }
          : { kind: "variant", name: e.name, payload: null };
      case "field":
        return e.name === "count" && info(e.base)?.type.kind === "list"
          ? { kind: "count", base: expr(e.base) }
          : { kind: "field", base: expr(e.base), name: e.name };
      case "index":
        return { kind: "index", base: expr(e.base), index: expr(e.index) };
      case "call": {
        const target = info(e)?.target,
          callee = target ? ir.symbols.get(target) : undefined;
        if (callee && callable(callee))
          return {
            kind: "call",
            symbolId: callee.id,
            args: e.args.map((a) => expr(a.expr)),
          };
        if (e.args.length > 1)
          throw new BodyUnsupported(`Unresolved call ${e.name}`);
        return {
          kind: "variant",
          name: e.name,
          payload: e.args[0] ? expr(e.args[0].expr) : null,
        };
      }
      case "record": {
        const t = info(e)?.type;
        if (t?.kind !== "nominal")
          throw new BodyUnsupported(`Unresolved record ${e.name}`);
        return {
          kind: "record",
          symbolId: t.id,
          fields: e.fields.map((f) => ({ name: f.name, value: expr(f.value) })),
        };
      }
      case "list":
        return { kind: "list", items: e.items.map(expr) };
      case "unary":
        return { kind: "unary", op: e.op as "!" | "-", expr: expr(e.expr) };
      case "binary": {
        const operand = info(e.left)?.type;
        return {
          kind: "binary",
          op: e.op,
          left: expr(e.left),
          right: expr(e.right),
          ...(["==", "!="].includes(e.op) && operand?.kind !== "primitive"
            ? { structural: true as const }
            : {}),
        };
      }
      case "quantifier":
        return {
          kind: "quantifier",
          op: e.op,
          binder: e.binder.name,
          size: expr(e.binder.size),
          body: expr(e.body),
        };
      case "unknown":
        return { kind: "unknown", reason: e.reason };
    }
  };
  const block = (body: Stmt[]): ContractStatement[] => body.map(statement);
  const statement = (s: Stmt): ContractStatement => {
    switch (s.kind) {
      case "let": {
        const t = info(s.expr)?.type;
        if (!t) throw new BodyUnsupported(`Untyped local ${s.name}`);
        return { kind: "let", name: s.name, type: type(t), value: expr(s.expr) };
      }
      case "invoke": {
        const target = info(s)?.target,
          callee = target ? ir.symbols.get(target) : undefined;
        if (!callee || !callable(callee))
          throw new BodyUnsupported(`Unresolved call ${s.name}`);
        return {
          kind: "call",
          symbolId: callee.id,
          args: s.args.map((a) => expr(a.expr)),
          binding: s.binding,
          tagged: tagged(info(s)?.type),
        };
      }
      case "if":
        return {
          kind: "if",
          test: expr(s.test),
          yes: block(s.yes),
          no: block(s.no),
        };
      case "match":
        return {
          kind: "match",
          value: expr(s.expr),
          arms: s.arms.map((a) => ({
            tag: a.tag,
            binding: a.binding,
            body: block(a.body),
          })),
        };
      case "for":
        return {
          kind: "for",
          name: s.name,
          over: info(s.count)?.type.kind === "list" ? "list" : "count",
          source: expr(s.count),
          body: block(s.body),
        };
      case "retry":
        return {
          kind: "retry",
          count: expr(s.count),
          outcome: s.outcome,
          body: block(s.body),
        };
      case "return":
      case "propagate":
        return { kind: "return", value: expr(s.expr) };
      case "assert":
        return { kind: "assert", value: expr(s.expr) };
      case "own":
        return { kind: "note", text: `own ${s.name}: ${s.resource}` };
      case "move":
        return { kind: "note", text: `move ${s.name}` };
      case "transition":
        return { kind: "note", text: `transition ${s.name} -> ${s.state}` };
      case "unknown":
        return { kind: "unknown", reason: s.reason };
    }
  };
  if (d.kind === "op") return undefined;
  if (d.expr) return { statements: [{ kind: "return", value: expr(d.expr) }] };
  if (!d.body) return undefined;
  return {
    statements: block(d.body),
    ...(d.cancel ? { cancel: block(d.cancel) } : {}),
  };
}

/** Lower a self-contained machine; throws BodyUnsupported for composition. */
export function lowerMachine(m: Machine): ContractMachine {
  const params = new Map((m.params ?? []).map((p) => [p.name, p.value]));
  const states = new Set(m.states.map((s) => s.name));
  const size = (e: Expr): string => {
    if (e.kind === "literal" && typeof e.value === "bigint")
      return String(e.value);
    if (e.kind === "name" && params.has(e.name))
      return String(params.get(e.name));
    throw new BodyUnsupported("A size is an integer or a machine parameter");
  };
  const expr = (e: Expr, locals: ReadonlySet<string>): ContractExpr => {
    switch (e.kind) {
      case "literal":
        return typeof e.value === "bigint"
          ? { kind: "integer", value: String(e.value) }
          : { kind: "literal", value: e.value };
      case "name":
        if (locals.has(e.name)) return { kind: "local", name: e.name };
        if (params.has(e.name))
          return { kind: "integer", value: String(params.get(e.name)) };
        if (states.has(e.name)) return { kind: "state", name: e.name };
        throw new BodyUnsupported(`Unknown machine name ${e.name}`);
      case "index":
        return {
          kind: "index",
          base: expr(e.base, locals),
          index: expr(e.index, locals),
        };
      case "quantifier":
        return {
          kind: "quantifier",
          op: e.op,
          binder: e.binder.name,
          size: { kind: "integer", value: size(e.binder.size) },
          body: expr(e.body, new Set([...locals, e.binder.name])),
        };
      case "unary":
        return { kind: "unary", op: e.op as "!" | "-", expr: expr(e.expr, locals) };
      case "binary":
        return {
          kind: "binary",
          op: e.op,
          left: expr(e.left, locals),
          right: expr(e.right, locals),
        };
      default:
        throw new BodyUnsupported(
          e.kind === "field"
            ? `Machine ${m.name} reads another machine's state; composed machines are not emitted yet`
            : `Unsupported machine expression ${e.kind}`,
        );
    }
  };
  const binders = (ps: { name: string; size: Expr }[] | undefined) =>
    (ps ?? []).map((p) => ({ name: p.name, size: size(p.size) }));
  const none = new Set<string>();
  return {
    symbolId: m.id,
    name: m.name,
    states: m.states.map((s) => {
      if (!["Bool", "Int", "Nat"].includes(s.type.name))
        throw new BodyUnsupported(`Unsupported machine state type ${s.type.name}`);
      return {
        name: s.name,
        type: s.type.name as "Bool" | "Int" | "Nat",
        ...(s.size ? { size: size(s.size) } : {}),
        init: expr(s.init, none),
      };
    }),
    events: m.events.map((e) => {
      const params = binders(e.params),
        locals = new Set(params.map((p) => p.name));
      if (e.updates.some((u) => u.name.includes(".")))
        throw new BodyUnsupported(
          `Machine ${m.name} assigns another machine's state; composed machines are not emitted yet`,
        );
      return {
        name: e.name,
        params,
        guard: expr(e.guard, locals),
        updates: e.updates.map((u) => ({
          name: u.name,
          ...(u.index ? { index: expr(u.index, locals) } : {}),
          value: expr(u.expr, locals),
        })),
      };
    }),
    invariants: m.invariants.map((i) => {
      const params = binders(i.params);
      return {
        name: i.name,
        params,
        value: expr(i.expr, new Set(params.map((p) => p.name))),
      };
    }),
  };
}
