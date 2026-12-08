// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import type {
  Expr,
  TypeRef,
  Stmt,
  Decl,
  Callable,
  Machine,
  MachineIndex,
} from "./ast.js";
import {
  ParseError,
  eat,
  id,
  is,
  list,
  names,
  need,
  peek,
  qualified,
  span,
  take,
  type Cursor,
} from "./parser-cursor.js";
import { expr, params, typeRef } from "./parser-expressions.js";
import { block, meta } from "./parser-statements.js";
import { durationMs, type Token } from "./lexer.js";
const builtinTypes = new Set([
  "Int",
  "Nat",
  "Bool",
  "String",
  "Unit",
  "Duration",
  "List",
  "Result",
]);
/** `type A = String;` or `type A = Name<...>;` is an alias; a bare user name
 * stays a one-variant union, as it was before aliases existed. */
function aliasStart(c: Cursor): boolean {
  const t = peek(c);
  return (
    t.kind === "id" &&
    (builtinTypes.has(t.text) || c.tokens[c.p + 1]?.text === "<")
  );
}
/** `<T, U>` after a declaration's name, or none. */
function typeParameterList(c: Cursor): string[] {
  const params: string[] = [];
  if (eat(c, "<"))
    list(c, ">", () => {
      params.push(id(c));
    });
  return params;
}
export function declaration(c: Cursor, file: string): Decl {
  const start = take(c),
    nameStart = peek(c).span,
    name = qualified(c),
    base = {
      name,
      id: `${file}#${name}`,
      span: start.span,
      nameSpan: span(c, nameStart),
    };
  switch (start.text) {
    case "interface":
      return {
        ...base,
        kind: "interface",
        members: members(c, file, base),
        span: span(c, start.span),
      };
    case "impl": {
      need(c, "for");
      const targetStart = peek(c).span,
        target = id(c),
        targetSpan = span(c, targetStart),
        implBase = {
          ...base,
          name: `${name} for ${target}`,
          id: `${file}#${name} for ${target}`,
        };
      return {
        ...implBase,
        kind: "impl",
        interface: name,
        interfaceSpan: base.nameSpan,
        target,
        targetSpan,
        members: members(c, file, implBase, target),
        span: span(c, start.span),
      };
    }
    case "type": {
      const params = typeParameterList(c);
      const generic = params.length ? { typeParams: params } : {};
      need(c, "=");
      const variants: Extract<Decl, { kind: "type" }>["variants"] = [];
      let fields: Extract<Decl, { kind: "type" }>["fields"] = null;
      if (eat(c, "{")) {
        fields = [];
        const f = fields;
        list(c, "}", () => {
          const s = peek(c).span,
            name = id(c);
          if (is(c, "?"))
            throw new ParseError(
              peek(c),
              "Optional fields use the built-in Option<T>, for example value: Option<Nat>. The '?' shorthand is not supported.",
            );
          need(c, ":");
          f.push({ name, type: typeRef(c), span: span(c, s) });
        });
      } else if (is(c, "(")) {
        typeRef(c); // reports that tuples are records
      } else if (aliasStart(c)) {
        const alias = typeRef(c);
        if (is(c, "|"))
          throw new ParseError(
            peek(c),
            `${alias.name} is a type, so it cannot be a union variant. Name each variant and carry the type as its payload, for example Text(String) | Count(Nat)`,
          );
        let range: { min: bigint; max: bigint; span: Span } | undefined;
        if (eat(c, "in")) {
          const from = peek(c).span;
          const integer = (): bigint => {
            const negative = eat(c, "-"),
              t = take(c);
            if (t.kind !== "int") throw new ParseError(t, "Expected integer");
            return BigInt(t.text) * (negative ? -1n : 1n);
          };
          const min = integer();
          need(c, "..");
          range = { min, max: integer(), span: span(c, from) };
        }
        need(c, ";");
        return {
          ...base,
          kind: "type",
          ...generic,
          alias,
          ...(range ? { range } : {}),
          fields: null,
          variants: [],
          span: span(c, start.span),
        };
      } else {
        if (is(c, "|"))
          throw new ParseError(
            peek(c),
            "Write union variants without a leading '|', for example Ready | Done",
          );
        do {
          if (peek(c).kind === "str")
            throw new ParseError(
              peek(c),
              "Use named union variants, for example Ready | Done; quoted string-literal unions are not supported",
            );
          const s = peek(c).span,
            name = id(c);
          let payload: TypeRef | null = null;
          if (eat(c, "(")) {
            payload = typeRef(c);
            need(c, ")");
          }
          variants.push({ name, payload, span: span(c, s) });
        } while (eat(c, "|"));
      }
      need(c, ";");
      return {
        ...base,
        kind: "type",
        ...generic,
        fields,
        variants,
        span: span(c, start.span),
      };
    }
    case "resource": {
      need(c, "{");
      need(c, "states");
      const states = names(c);
      need(c, ";");
      need(c, "initial");
      const initial = id(c);
      need(c, ";");
      need(c, "terminal");
      const terminal = names(c);
      need(c, ";");
      const transitions: { from: string; to: string }[] = [];
      while (!is(c, "}")) {
        const from = id(c);
        need(c, "->");
        const to = id(c);
        need(c, ";");
        transitions.push({ from, to });
      }
      need(c, "}");
      return {
        ...base,
        kind: "resource",
        states,
        initial,
        terminal,
        transitions,
        span: span(c, start.span),
      };
    }
    case "op":
    case "flow":
    case "rule": {
      const typeParams = typeParameterList(c);
      const paramsStart = peek(c).span,
        ps = params(c),
        paramsSpan = span(c, paramsStart);
      need(c, "->");
      const result = typeRef(c);
      const m = meta(c);
      let body: Stmt[] | null = null,
        ex: Expr | null = null,
        cancel: Stmt[] | null = null;
      let bodySpan: Span | undefined, cancelSpan: Span | undefined;
      if (start.text === "rule") {
        need(c, "=");
        ex = expr(c);
        need(c, ";");
      } else if (start.text === "op") need(c, ";");
      else {
        const parsed = block(c);
        body = parsed.body;
        bodySpan = parsed.span;
        if (eat(c, "on")) {
          need(c, "cancel");
          const parsedCancel = block(c);
          cancel = parsedCancel.body;
          cancelSpan = parsedCancel.span;
        }
      }
      return {
        ...base,
        kind: start.text,
        ...(typeParams.length ? { typeParams } : {}),
        params: ps,
        paramsSpan,
        result,
        meta: m,
        body,
        ...(bodySpan ? { bodySpan } : {}),
        expr: ex,
        cancel,
        ...(cancelSpan ? { cancelSpan } : {}),
        span: span(c, start.span),
      } satisfies Callable;
    }
    case "machine": {
      const states: Machine["states"] = [],
        events: Machine["events"] = [],
        invariants: Machine["invariants"] = [],
        liveness: NonNullable<Machine["liveness"]> = [];
      let clock: Machine["clock"];
      const machineParams: NonNullable<Machine["params"]> = [];
      if (eat(c, "("))
        list(c, ")", () => {
          const s = peek(c).span,
            n = id(c);
          need(c, ":");
          const type = typeRef(c);
          if (type.name !== "Nat")
            throw new ParseError(
              peek(c),
              `Machine parameter ${n} is a Nat size, for example ${n}: Nat = 3`,
            );
          if (!eat(c, "="))
            throw new ParseError(
              peek(c),
              `Machine parameter ${n} needs a fixed value for checking, for example ${n}: Nat = 3`,
            );
          const v = take(c);
          if (v.kind !== "int") throw new ParseError(v, "Expected integer");
          machineParams.push({
            name: n,
            value: BigInt(v.text),
            span: span(c, s),
          });
        });
      need(c, "{");
      while (!is(c, "}") && peek(c).kind !== "eof") {
        const t = take(c),
          fair = t.text === "fair";
        if (fair) need(c, "event");
        if (t.text === "clock") {
          if (clock) throw new ParseError(t, "A machine has one clock");
          const step = take(c);
          if (step.kind !== "duration")
            throw new ParseError(
              step,
              "A clock step is a duration, for example clock 1min;",
            );
          const guard = eat(c, "when") ? expr(c) : undefined;
          need(c, ";");
          clock = {
            step: durationMs(step.text),
            stepSpan: step.span,
            ...(guard ? { guard } : {}),
            span: span(c, t.span),
          };
          continue;
        }
        const n = id(c);
        if (t.text === "timer") {
          // `timer age[clients] upto 30min;`: one timer per index.
          let size: Expr | undefined;
          if (eat(c, "[")) {
            size = expr(c);
            need(c, "]");
          }
          need(c, "upto");
          const bound = take(c);
          if (bound.kind !== "duration")
            throw new ParseError(
              bound,
              `A timer bound is a duration, for example timer ${n} upto 30min;`,
            );
          const init: Expr = eat(c, "=")
            ? expr(c)
            : { kind: "literal", value: 0n, duration: true, span: bound.span };
          need(c, ";");
          states.push({
            name: n,
            ...(size ? { size } : {}),
            type: { name: "Duration", args: [], span: bound.span },
            min: 0n,
            max: durationMs(bound.text),
            maxSpan: bound.span,
            init,
            timer: true,
            span: span(c, t.span),
          });
          continue;
        }
        if (t.text === "state") {
          let size: Expr | undefined;
          if (eat(c, "[")) {
            size = expr(c);
            need(c, "]");
          }
          need(c, ":");
          const type = typeRef(c);
          let min: bigint | null = null,
            max: bigint | null = null;
          let minSpan: Span | undefined, maxSpan: Span | undefined;
          // A Duration state's range is written in durations.
          const bound = (limit: Token): bigint => {
            const kind = type.name === "Duration" ? "duration" : "int";
            if (limit.kind !== kind)
              throw new ParseError(
                limit,
                kind === "int" ? "Expected integer" : "Expected a duration",
              );
            return kind === "int" ? BigInt(limit.text) : durationMs(limit.text);
          };
          if (eat(c, "in")) {
            const minStart = peek(c).span.start;
            const negative = eat(c, "-");
            const a = take(c);
            min = bound(a) * (negative ? -1n : 1n);
            minSpan = { ...a.span, start: minStart };
            need(c, "..");
            const maxStart = peek(c).span.start;
            const neg = eat(c, "-"),
              b = take(c);
            max = bound(b) * (neg ? -1n : 1n);
            maxSpan = { ...b.span, start: maxStart };
          }
          let length: { max: bigint; span: Span } | undefined;
          if (eat(c, "max")) {
            const most = take(c);
            if (most.kind !== "int")
              throw new ParseError(most, "Expected integer");
            length = { max: BigInt(most.text), span: most.span };
          }
          need(c, "=");
          const init = expr(c);
          need(c, ";");
          states.push({
            name: n,
            ...(size ? { size } : {}),
            type,
            min,
            max,
            ...(minSpan ? { minSpan } : {}),
            ...(maxSpan ? { maxSpan } : {}),
            ...(length ? { length } : {}),
            init,
            span: span(c, t.span),
          });
        } else if (t.text === "event" || fair) {
          const binders = indexBinders(c);
          need(c, "when");
          const guard = expr(c),
            updates: Machine["events"][number]["updates"] = [];
          need(c, "{");
          while (!is(c, "}") && peek(c).kind !== "eof") {
            const s = peek(c).span;
            let name = id(c);
            // `M.s = ...` assigns a composed machine's state.
            if (eat(c, ".")) name += "." + id(c);
            let index: Expr | undefined;
            if (eat(c, "[")) {
              index = expr(c);
              need(c, "]");
            }
            need(c, "=");
            const e = expr(c);
            need(c, ";");
            updates.push({
              name,
              ...(index ? { index } : {}),
              expr: e,
              span: span(c, s),
            });
          }
          need(c, "}");
          events.push({
            name: n,
            ...(binders ? { params: binders } : {}),
            ...(fair ? { fair } : {}),
            guard,
            updates,
            span: span(c, t.span),
          });
        } else if (t.text === "invariant") {
          const binders = indexBinders(c);
          need(c, "=");
          const e = expr(c);
          need(c, ";");
          invariants.push({
            name: n,
            ...(binders ? { params: binders } : {}),
            expr: e,
            span: span(c, t.span),
          });
        } else if (t.text === "eventually") {
          const binders = indexBinders(c),
            after = eat(c, "after") ? expr(c) : undefined;
          need(c, "=");
          const e = expr(c);
          need(c, ";");
          liveness.push({
            name: n,
            ...(binders ? { params: binders } : {}),
            ...(after ? { after } : {}),
            expr: e,
            span: span(c, t.span),
          });
        } else
          throw new ParseError(
            t,
            "Expected state, timer, clock, event, fair event, invariant or eventually",
          );
      }
      need(c, "}");
      return {
        ...base,
        kind: "machine",
        ...(machineParams.length ? { params: machineParams } : {}),
        states,
        events,
        invariants,
        ...(liveness.length ? { liveness } : {}),
        ...(clock ? { clock } : {}),
        span: span(c, start.span),
      };
    }
    default:
      throw new ParseError(start, `Unknown declaration '${start.text}'`);
  }
}
/** Optional `(w in workers, ...)` binders of a machine event or invariant. */
/** `{ op m(...) -> T meta; ... }`: member ops named `Owner.m`, where Owner is
 * the interface, or for an impl the implementing type. */
function members(
  c: Cursor,
  file: string,
  container: { id: string; name: string },
  owner = container.name,
): Callable[] {
  need(c, "{");
  const found: Callable[] = [];
  while (!is(c, "}") && peek(c).kind !== "eof") {
    // An interface may also share a default: a flow with a body that every
    // implementation uses, written against `self`.
    if (!is(c, "op") && !(owner === container.name && is(c, "flow")))
      throw new ParseError(
        peek(c),
        owner === container.name
          ? "Interface members are operations (op name(inputs) -> Type;) or shared defaults (flow name(inputs) -> Type { ... })"
          : "Implementation members are operations: op name(inputs) -> Type;",
      );
    const d = declaration(c, file) as Callable;
    found.push({
      ...d,
      name: `${owner}.${d.name}`,
      id: `${file}#${owner}.${d.name}`,
      member: { of: container.id, name: d.name },
    });
  }
  need(c, "}");
  return found;
}
function indexBinders(c: Cursor): MachineIndex[] | undefined {
  if (!eat(c, "(")) return undefined;
  const binders: MachineIndex[] = [];
  list(c, ")", () => {
    const s = peek(c).span,
      name = id(c);
    need(c, "in");
    binders.push({ name, size: expr(c), span: span(c, s) });
  });
  return binders;
}
