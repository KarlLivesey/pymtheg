// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import {
  wildcard,
  type Meta,
  type SelectArm,
  type SelectArmHead,
  type Stmt,
} from "./ast.js";
import {
  ParseError,
  eat,
  id,
  is,
  names,
  need,
  peek,
  qualified,
  span,
  str,
  take,
  type Cursor,
} from "./parser-cursor.js";
import { args, expr, typeRef } from "./parser-expressions.js";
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
    const start = peek(c).span,
      k = peek(c).text;
    let input: { name: string; span: Span } | undefined;
    if (eat(c, "effects")) {
      need(c, "(");
      if (!is(c, ")")) m.effects.push(...names(c));
      need(c, ")");
      m.effectSpans!.push(span(c, start));
    } else if (k === "cost" || k === "overhead" || k === "budget") {
      take(c);
      const metric = id(c);
      let quality: "exact" | "upper" = "upper";
      if (k === "budget") need(c, "<=");
      else if (eat(c, "exact")) quality = "exact";
      else need(c, "upper");
      m.costs.push({
        kind: k,
        metric,
        quality,
        expr: expr(c),
        span: span(c, start),
      });
    } else if (eat(c, "bound")) {
      // A parameter, or a field path on one (`bound c.max <= 5`).
      input = { name: peek(c).text, span: peek(c).span };
      const n = qualified(c);
      need(c, "<=");
      const t = take(c);
      if (t.kind !== "int")
        throw new ParseError(t, "Bound must be a nonnegative integer");
      m.bounds[n] = BigInt(t.text);
    } else if (eat(c, "requires")) m.requires.push(expr(c));
    else if (eat(c, "ensures")) m.ensures.push(expr(c));
    else if (eat(c, "settles")) {
      input = { name: peek(c).text, span: peek(c).span };
      const param = id(c);
      need(c, "on");
      need(c, "(");
      const outcomes = names(c);
      need(c, ")");
      m.settles.push({ param, outcomes });
    } else if (eat(c, "protocol")) {
      const machine = id(c);
      need(c, "{");
      need(c, "submit");
      const submit = id(c);
      need(c, ";");
      const outcomes: NonNullable<Meta["protocol"]>["outcomes"] = [];
      while (!is(c, "}") && peek(c).kind !== "eof") {
        const start = peek(c).span;
        need(c, "outcome");
        const value = expr(c);
        need(c, "when");
        const guard = expr(c);
        need(c, ";");
        outcomes.push({ value, guard, span: span(c, start) });
      }
      need(c, "}");
      m.protocol = { machine, submit, outcomes, span: span(c, start) };
    } else if (eat(c, "creates")) {
      need(c, "result");
      m.creates = true;
    } else if (k === "timeout" || k === "deadline") {
      take(c);
      if (m[k]) throw new ParseError(peek(c), `Only one ${k} is allowed`);
      m[k] = { expr: expr(c), span: span(c, start) };
    } else if (eat(c, "atomic")) m.atomic = true;
    else if (eat(c, "stable")) m.stable = true;
    else break;
    m.clauses!.push({
      kind: k,
      span: span(c, start),
      ...(input ? { input } : {}),
    });
  }
  return m;
}
export function block(c: Cursor): { body: Stmt[]; span: Span } {
  if (++c.depth > 200)
    throw new ParseError(peek(c), "Block nesting exceeds 200");
  const start = need(c, "{").span;
  const a: Stmt[] = [];
  while (!is(c, "}") && peek(c).kind !== "eof") a.push(stmt(c));
  need(c, "}");
  c.depth--;
  return { body: a, span: span(c, start) };
}
/** The word a statement starts with, read as a channel statement only when
 * its shape follows (`branch {`, `send ch(`, `close ch;`), so a local of
 * that name is still assigned as before. */
function channelStatement(c: Cursor): string | null {
  const word = peek(c).text,
    after = c.tokens[c.p + 1],
    then = c.tokens[c.p + 2];
  if (word === "branch" && after?.text === "{") return word;
  if (word === "send" && after?.kind === "id" && then?.text === "(")
    return word;
  if (word === "close" && after?.kind === "id" && then?.text === ";")
    return word;
  if (word === "recv" && after?.kind === "id" && then?.text === "as")
    return word;
  if (word === "select" && after?.text === "{") return word;
  return null;
}
export function stmt(c: Cursor): Stmt {
  const channel = channelStatement(c);
  const t = take(c);
  let s: Stmt;
  switch (channel ?? t.text) {
    case "branch": {
      const body = block(c);
      s = {
        kind: "branch",
        body: body.body,
        bodySpan: body.span,
        span: span(c, t.span),
      };
      break;
    }
    case "send": {
      const channelSpan = peek(c).span,
        name = id(c);
      need(c, "(");
      const value = expr(c);
      need(c, ")");
      need(c, ";");
      s = {
        kind: "send",
        channel: name,
        value,
        channelSpan,
        span: span(c, t.span),
      };
      break;
    }
    case "close": {
      const channelSpan = peek(c).span,
        name = id(c);
      need(c, ";");
      s = { kind: "close", channel: name, channelSpan, span: span(c, t.span) };
      break;
    }
    case "recv": {
      const channelSpan = peek(c).span,
        channel = id(c);
      need(c, "as");
      const nameSpan = peek(c).span,
        name = id(c);
      need(c, ";");
      s = {
        kind: "recv",
        channel,
        name,
        channelSpan,
        nameSpan,
        span: span(c, t.span),
      };
      break;
    }
    case "select": {
      need(c, "{");
      const arms: SelectArm[] = [];
      while (!eat(c, "}")) {
        const start = peek(c).span,
          op = take(c).text;
        if (op !== "recv" && op !== "send")
          throw new ParseError(
            peek(c),
            "A select arm is recv ch as x => { ... } or send ch(v) => { ... }",
          );
        const channelSpan = peek(c).span,
          channel = id(c);
        let arm: SelectArmHead;
        if (op === "recv") {
          need(c, "as");
          const nameSpan = peek(c).span;
          arm = { op, channel, name: id(c), nameSpan, channelSpan };
        } else {
          need(c, "(");
          const value = expr(c);
          need(c, ")");
          arm = { op, channel, value, channelSpan };
        }
        need(c, "=>");
        const body = block(c);
        arms.push({
          ...arm,
          body: body.body,
          bodySpan: body.span,
          span: span(c, start),
        });
      }
      s = { kind: "select", arms, span: span(c, t.span) };
      break;
    }
    case "let": {
      const mutable = is(c, "mut") && c.tokens[c.p + 1]?.kind === "id";
      if (mutable) take(c);
      const nameSpan = peek(c).span,
        name = id(c),
        declared = eat(c, ":") ? typeRef(c) : undefined;
      need(c, "=");
      const e = expr(c),
        propagates = eat(c, "?");
      need(c, ";");
      if (propagates && (mutable || declared))
        throw new ParseError(t, "A ? binding takes no mut or type");
      s = propagates
        ? { kind: "try", name, nameSpan, expr: e, span: span(c, t.span) }
        : {
            kind: "let",
            name,
            nameSpan,
            expr: e,
            ...(mutable ? { mutable } : {}),
            ...(declared ? { type: declared } : {}),
            span: span(c, t.span),
          };
      break;
    }
    case "call": {
      const nameSpan = peek(c).span,
        name = qualified(c),
        a = args(c),
        bindingSpan = eat(c, "as") ? peek(c).span : undefined,
        binding = bindingSpan ? id(c) : null;
      need(c, ";");
      s = {
        kind: "invoke",
        name,
        nameSpan,
        args: a,
        binding,
        ...(bindingSpan ? { bindingSpan } : {}),
        span: span(c, t.span),
      };
      break;
    }
    case "if": {
      const test = expr(c),
        yes = block(c),
        no = eat(c, "else") ? block(c) : null;
      s = {
        kind: "if",
        test,
        yes: yes.body,
        no: no?.body ?? [],
        yesSpan: yes.span,
        ...(no ? { noSpan: no.span } : {}),
        span: span(c, t.span),
      };
      break;
    }
    case "match": {
      const e = expr(c);
      need(c, "{");
      const arms: Extract<Stmt, { kind: "match" }>["arms"] = [];
      while (!is(c, "}") && peek(c).kind !== "eof") {
        const start = peek(c).span,
          tag = eat(c, wildcard) ? wildcard : id(c);
        let binding: string | null = null,
          bindingSpan: Span | undefined;
        if (tag !== wildcard && eat(c, "(")) {
          bindingSpan = peek(c).span;
          binding = id(c);
          need(c, ")");
        }
        need(c, "=>");
        const body = block(c);
        arms.push({
          tag,
          binding,
          ...(bindingSpan ? { bindingSpan } : {}),
          body: body.body,
          bodySpan: body.span,
          span: span(c, start),
        });
      }
      need(c, "}");
      s = { kind: "match", expr: e, arms, span: span(c, t.span) };
      break;
    }
    case "parallel": {
      let each: Extract<Stmt, { kind: "parallel" }>["each"];
      if (eat(c, "for")) {
        const nameSpan = peek(c).span,
          name = id(c);
        need(c, "in");
        each = { name, count: expr(c), nameSpan };
      }
      const body = block(c);
      s = {
        kind: "parallel",
        ...(each ? { each } : {}),
        body: body.body,
        bodySpan: body.span,
        span: span(c, t.span),
      };
      break;
    }
    case "for": {
      const nameSpan = peek(c).span,
        name = id(c);
      need(c, "in");
      const count = expr(c),
        body = block(c);
      s = {
        kind: "for",
        name,
        nameSpan,
        count,
        body: body.body,
        bodySpan: body.span,
        span: span(c, t.span),
      };
      break;
    }
    case "retry": {
      const count = expr(c);
      need(c, "on");
      const outcome = id(c),
        backoffStart = peek(c).span;
      let backoff: Extract<Stmt, { kind: "retry" }>["backoff"];
      if (eat(c, "backoff")) {
        // `..` binds looser than any operator, so the base ends before it.
        const base = expr(c),
          cap = eat(c, "..") ? expr(c) : undefined;
        backoff = {
          base,
          ...(cap ? { cap } : {}),
          span: span(c, backoffStart),
        };
      }
      const withinStart = peek(c).span;
      const within = eat(c, "within")
        ? { expr: expr(c), span: span(c, withinStart) }
        : undefined;
      const body = block(c);
      s = {
        kind: "retry",
        count,
        outcome,
        ...(backoff ? { backoff } : {}),
        ...(within ? { within } : {}),
        body: body.body,
        bodySpan: body.span,
        span: span(c, t.span),
      };
      break;
    }
    case "return":
    case "propagate":
    case "assert": {
      const e = expr(c);
      need(c, ";");
      s = {
        kind: t.text as "return" | "propagate" | "assert",
        expr: e,
        span: span(c, t.span),
      };
      break;
    }
    case "own": {
      const nameSpan = peek(c).span;
      const name = id(c);
      need(c, ":");
      const resourceStart = peek(c).span;
      const resource = qualified(c);
      const resourceSpan = span(c, resourceStart);
      need(c, ";");
      s = {
        kind: "own",
        name,
        resource,
        nameSpan,
        resourceSpan,
        span: span(c, t.span),
      };
      break;
    }
    case "move": {
      const nameSpan = peek(c).span;
      const name = id(c);
      need(c, ";");
      s = { kind: "move", name, nameSpan, span: span(c, t.span) };
      break;
    }
    case "transition": {
      const nameSpan = peek(c).span;
      const name = id(c);
      need(c, "->");
      const stateSpan = peek(c).span;
      const state = id(c);
      need(c, ";");
      s = {
        kind: "transition",
        name,
        state,
        nameSpan,
        stateSpan,
        span: span(c, t.span),
      };
      break;
    }
    case "unknown": {
      const reasonSpan = peek(c).span,
        reason = str(c);
      need(c, ";");
      s = { kind: "unknown", reason, reasonSpan, span: span(c, t.span) };
      break;
    }
    case "while": {
      const test = expr(c),
        bound = eat(c, "bound") ? expr(c) : null,
        body = block(c);
      s = {
        kind: "while",
        test,
        bound,
        body: body.body,
        bodySpan: body.span,
        span: span(c, t.span),
      };
      break;
    }
    case "await":
      throw new ParseError(
        t,
        "Use call operation(input) as result; for a component call. Model asynchronous delivery and uncertainty with a finite event machine; JavaScript-style await is not supported.",
      );
    default:
      if (t.kind === "id" && is(c, "("))
        throw new ParseError(
          t,
          `Use call ${t.text}(input); for a component call, or call ${t.text}(input) as result; when it returns a value. For a pure rule, use its value in let or return.`,
        );
      if (t.kind !== "id" || !eat(c, "="))
        throw new ParseError(t, `Expected statement, found '${t.text}'`);
      {
        const e = expr(c);
        need(c, ";");
        s = {
          kind: "assign",
          name: t.text,
          nameSpan: t.span,
          expr: e,
          span: span(c, t.span),
        };
      }
  }
  return s;
}
