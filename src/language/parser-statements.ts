// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import type { Meta, Stmt } from "./ast.js";
import { ParseError, type Cursor } from "./parser-cursor.js";
import { args, expr } from "./parser-expressions.js";
export function meta(c: Cursor): Meta {
  const m: Meta = {
    clauses: [],
    effects: [],
    effectSpans: [],
    costs: [],
    bounds: Object.create(null) as Record<string, bigint>,
    requires: [],
    ensures: [],
    settles: [],
    stable: false,
    creates: false,
  };
  while (true) {
    const start = c.peek().span,
      k = c.peek().text;
    if (c.eat("effects")) {
      c.need("(");
      if (!c.is(")")) m.effects.push(...c.names());
      c.need(")");
      m.effectSpans!.push(c.span(start));
    } else if (k === "cost" || k === "overhead" || k === "budget") {
      c.take();
      const metric = c.id();
      let quality: "exact" | "upper" = "upper";
      if (k === "budget") c.need("<=");
      else if (c.eat("exact")) quality = "exact";
      else c.need("upper");
      m.costs.push({
        kind: k,
        metric,
        quality,
        expr: expr(c),
        span: c.span(start),
      });
    } else if (c.eat("bound")) {
      const n = c.id();
      c.need("<=");
      const t = c.take();
      if (t.kind !== "int")
        throw new ParseError(t, "Bound must be a nonnegative integer");
      m.bounds[n] = BigInt(t.text);
    } else if (c.eat("requires")) m.requires.push(expr(c));
    else if (c.eat("ensures")) m.ensures.push(expr(c));
    else if (c.eat("settles")) {
      const param = c.id();
      c.need("on");
      c.need("(");
      const outcomes = c.names();
      c.need(")");
      m.settles.push({ param, outcomes });
    } else if (c.eat("protocol")) {
      const machine = c.id();
      c.need("{");
      c.need("submit");
      const submit = c.id();
      c.need(";");
      const outcomes: NonNullable<Meta["protocol"]>["outcomes"] = [];
      while (!c.is("}") && c.peek().kind !== "eof") {
        const start = c.peek().span;
        c.need("outcome");
        const value = expr(c);
        c.need("when");
        const guard = expr(c);
        c.need(";");
        outcomes.push({ value, guard, span: c.span(start) });
      }
      c.need("}");
      m.protocol = { machine, submit, outcomes, span: c.span(start) };
    } else if (c.eat("creates")) {
      c.need("result");
      m.creates = true;
    } else if (c.eat("atomic")) m.atomic = true;
    else if (c.eat("stable")) m.stable = true;
    else break;
    m.clauses!.push({ kind: k, span: c.span(start) });
  }
  return m;
}
export function block(c: Cursor): { body: Stmt[]; span: Span } {
  if (++c.depth > 200)
    throw new ParseError(c.peek(), "Block nesting exceeds 200");
  const start = c.need("{").span;
  const a: Stmt[] = [];
  while (!c.is("}") && c.peek().kind !== "eof") a.push(stmt(c));
  c.need("}");
  c.depth--;
  return { body: a, span: c.span(start) };
}
export function stmt(c: Cursor): Stmt {
  const t = c.take();
  let s: Stmt;
  switch (t.text) {
    case "let": {
      const name = c.id();
      c.need("=");
      const e = expr(c);
      c.need(";");
      s = { kind: "let", name, expr: e, span: c.span(t.span) };
      break;
    }
    case "call": {
      const name = c.qualified(),
        a = args(c),
        binding = c.eat("as") ? c.id() : null;
      c.need(";");
      s = { kind: "invoke", name, args: a, binding, span: c.span(t.span) };
      break;
    }
    case "if": {
      const test = expr(c),
        yes = block(c),
        no = c.eat("else") ? block(c) : null;
      s = {
        kind: "if",
        test,
        yes: yes.body,
        no: no?.body ?? [],
        yesSpan: yes.span,
        ...(no ? { noSpan: no.span } : {}),
        span: c.span(t.span),
      };
      break;
    }
    case "match": {
      const e = expr(c);
      c.need("{");
      const arms: Extract<Stmt, { kind: "match" }>["arms"] = [];
      while (!c.is("}") && c.peek().kind !== "eof") {
        const start = c.peek().span,
          tag = c.id();
        let binding: string | null = null;
        if (c.eat("(")) {
          binding = c.id();
          c.need(")");
        }
        c.need("=>");
        const body = block(c);
        arms.push({
          tag,
          binding,
          body: body.body,
          bodySpan: body.span,
          span: c.span(start),
        });
      }
      c.need("}");
      s = { kind: "match", expr: e, arms, span: c.span(t.span) };
      break;
    }
    case "for": {
      const name = c.id();
      c.need("in");
      const count = expr(c),
        body = block(c);
      s = {
        kind: "for",
        name,
        count,
        body: body.body,
        bodySpan: body.span,
        span: c.span(t.span),
      };
      break;
    }
    case "retry": {
      const count = expr(c);
      c.need("on");
      const outcome = c.id(),
        body = block(c);
      s = {
        kind: "retry",
        count,
        outcome,
        body: body.body,
        bodySpan: body.span,
        span: c.span(t.span),
      };
      break;
    }
    case "return":
    case "propagate":
    case "assert": {
      const e = expr(c);
      c.need(";");
      s = { kind: t.text, expr: e, span: c.span(t.span) };
      break;
    }
    case "own": {
      const nameSpan = c.peek().span;
      const name = c.id();
      c.need(":");
      const resourceStart = c.peek().span;
      const resource = c.qualified();
      const resourceSpan = c.span(resourceStart);
      c.need(";");
      s = {
        kind: "own",
        name,
        resource,
        nameSpan,
        resourceSpan,
        span: c.span(t.span),
      };
      break;
    }
    case "move": {
      const nameSpan = c.peek().span;
      const name = c.id();
      c.need(";");
      s = { kind: "move", name, nameSpan, span: c.span(t.span) };
      break;
    }
    case "transition": {
      const nameSpan = c.peek().span;
      const name = c.id();
      c.need("->");
      const stateSpan = c.peek().span;
      const state = c.id();
      c.need(";");
      s = {
        kind: "transition",
        name,
        state,
        nameSpan,
        stateSpan,
        span: c.span(t.span),
      };
      break;
    }
    case "unknown": {
      const reasonSpan = c.peek().span,
        reason = c.str();
      c.need(";");
      s = { kind: "unknown", reason, reasonSpan, span: c.span(t.span) };
      break;
    }
    case "while":
      throw new ParseError(
        t,
        "Use a bounded for loop, for example for i in attempts { ... }, with an explicit bound. Unbounded while loops are not supported.",
      );
    case "await":
      throw new ParseError(
        t,
        "Use call operation(input) as result; for a component call. Model asynchronous delivery and uncertainty with a finite event machine; JavaScript-style await is not supported.",
      );
    default:
      if (t.kind === "id" && c.is("("))
        throw new ParseError(
          t,
          `Use call ${t.text}(input); for a component call, or call ${t.text}(input) as result; when it returns a value. For a pure rule, use its value in let or return.`,
        );
      if (t.kind === "id" && c.is("="))
        throw new ParseError(
          t,
          `Local values are immutable. Use let nextValue = ...; to name the next value, or an explicit state-machine event for a state change; '${t.text} = ...' is not a statement.`,
        );
      throw new ParseError(t, `Expected statement, found '${t.text}'`);
  }
  return s;
}
