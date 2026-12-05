// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import type { Expr, TypeRef, Stmt, Decl, Callable, Machine } from "./ast.js";
import { ParseError, type Cursor } from "./parser-cursor.js";
import { expr, params, typeRef } from "./parser-expressions.js";
import { block, meta } from "./parser-statements.js";
export function declaration(c: Cursor, file: string): Decl {
  const start = c.take(),
    nameStart = c.peek().span,
    name = c.qualified(),
    base = {
      name,
      id: `${file}#${name}`,
      span: start.span,
      nameSpan: c.span(nameStart),
    };
  switch (start.text) {
    case "type": {
      c.need("=");
      const variants: Extract<Decl, { kind: "type" }>["variants"] = [];
      let fields: Extract<Decl, { kind: "type" }>["fields"] = null;
      if (c.eat("{")) {
        fields = [];
        const f = fields;
        c.list("}", () => {
          const s = c.peek().span,
            name = c.id();
          if (c.is("?"))
            throw new ParseError(
              c.peek(),
              "Optional fields use an explicit outcome type, for example type MaybeValue = None | Some(Nat); then value: MaybeValue. The '?' shorthand is not supported.",
            );
          c.need(":");
          f.push({ name, type: typeRef(c), span: c.span(s) });
        });
      } else {
        if (c.is("|"))
          throw new ParseError(
            c.peek(),
            "Write union variants without a leading '|', for example Ready | Done",
          );
        do {
          if (c.peek().kind === "str")
            throw new ParseError(
              c.peek(),
              "Use named union variants, for example Ready | Done; quoted string-literal unions are not supported",
            );
          const s = c.peek().span,
            name = c.id();
          let payload: TypeRef | null = null;
          if (c.eat("(")) {
            payload = typeRef(c);
            c.need(")");
          }
          variants.push({ name, payload, span: c.span(s) });
        } while (c.eat("|"));
      }
      c.need(";");
      return {
        ...base,
        kind: "type",
        fields,
        variants,
        span: c.span(start.span),
      };
    }
    case "resource": {
      c.need("{");
      c.need("states");
      const states = c.names();
      c.need(";");
      c.need("initial");
      const initial = c.id();
      c.need(";");
      c.need("terminal");
      const terminal = c.names();
      c.need(";");
      const transitions: { from: string; to: string }[] = [];
      while (!c.is("}")) {
        const from = c.id();
        c.need("->");
        const to = c.id();
        c.need(";");
        transitions.push({ from, to });
      }
      c.need("}");
      return {
        ...base,
        kind: "resource",
        states,
        initial,
        terminal,
        transitions,
        span: c.span(start.span),
      };
    }
    case "op":
    case "flow":
    case "rule": {
      const paramsStart = c.peek().span,
        ps = params(c),
        paramsSpan = c.span(paramsStart);
      c.need("->");
      const result = typeRef(c);
      const m = meta(c);
      let body: Stmt[] | null = null,
        ex: Expr | null = null,
        cancel: Stmt[] | null = null;
      let bodySpan: Span | undefined, cancelSpan: Span | undefined;
      if (start.text === "rule") {
        c.need("=");
        ex = expr(c);
        c.need(";");
      } else if (start.text === "op") c.need(";");
      else {
        const parsed = block(c);
        body = parsed.body;
        bodySpan = parsed.span;
        if (c.eat("on")) {
          c.need("cancel");
          const parsedCancel = block(c);
          cancel = parsedCancel.body;
          cancelSpan = parsedCancel.span;
        }
      }
      return {
        ...base,
        kind: start.text,
        params: ps,
        paramsSpan,
        result,
        meta: m,
        body,
        ...(bodySpan ? { bodySpan } : {}),
        expr: ex,
        cancel,
        ...(cancelSpan ? { cancelSpan } : {}),
        span: c.span(start.span),
      } satisfies Callable;
    }
    case "machine": {
      const states: Machine["states"] = [],
        events: Machine["events"] = [],
        invariants: Machine["invariants"] = [];
      c.need("{");
      while (!c.is("}") && c.peek().kind !== "eof") {
        const t = c.take(),
          n = c.id();
        if (t.text === "state") {
          c.need(":");
          const type = typeRef(c);
          let min: bigint | null = null,
            max: bigint | null = null;
          let minSpan: Span | undefined, maxSpan: Span | undefined;
          if (c.eat("in")) {
            const minStart = c.peek().span.start;
            const negative = c.eat("-");
            const a = c.take();
            if (a.kind !== "int") throw new ParseError(a, "Expected integer");
            min = BigInt(a.text) * (negative ? -1n : 1n);
            minSpan = { ...a.span, start: minStart };
            c.need("..");
            const maxStart = c.peek().span.start;
            const neg = c.eat("-"),
              b = c.take();
            if (b.kind !== "int") throw new ParseError(b, "Expected integer");
            max = BigInt(b.text) * (neg ? -1n : 1n);
            maxSpan = { ...b.span, start: maxStart };
          }
          c.need("=");
          const init = expr(c);
          c.need(";");
          states.push({
            name: n,
            type,
            min,
            max,
            ...(minSpan ? { minSpan } : {}),
            ...(maxSpan ? { maxSpan } : {}),
            init,
            span: c.span(t.span),
          });
        } else if (t.text === "event") {
          c.need("when");
          const guard = expr(c),
            updates: Machine["events"][number]["updates"] = [];
          c.need("{");
          while (!c.is("}") && c.peek().kind !== "eof") {
            const s = c.peek().span,
              name = c.id();
            c.need("=");
            const e = expr(c);
            c.need(";");
            updates.push({ name, expr: e, span: c.span(s) });
          }
          c.need("}");
          events.push({ name: n, guard, updates, span: c.span(t.span) });
        } else if (t.text === "invariant") {
          c.need("=");
          const e = expr(c);
          c.need(";");
          invariants.push({ name: n, expr: e, span: c.span(t.span) });
        } else throw new ParseError(t, "Expected state, event, or invariant");
      }
      c.need("}");
      return {
        ...base,
        kind: "machine",
        states,
        events,
        invariants,
        span: c.span(start.span),
      };
    }
    default:
      throw new ParseError(start, `Unknown declaration '${start.text}'`);
  }
}
