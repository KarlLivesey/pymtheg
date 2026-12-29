// SPDX-License-Identifier: MIT
import { finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import {
  wildcard,
  type Expr,
  type ExprArm,
  type Arg,
  type TypeRef,
  type Param,
  type PassMode,
} from "./ast.js";
import { durationMs } from "./lexer.js";
import {
  ParseError,
  eat,
  id,
  is,
  list,
  need,
  peek,
  qualified,
  span,
  str,
  take,
  type Cursor,
} from "./parser-cursor.js";
const precedence: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  in: 4,
  "<<": 5,
  ">>": 5,
  "+": 6,
  "-": 6,
  "*": 7,
  "/": 7,
  "%": 7,
};
/** `<<` or `>>`: two adjacent `<` or `>` tokens. The lexer keeps them apart
 * so that nested type arguments such as List<List<Nat>> still close. */
function shiftAt(c: Cursor): string | undefined {
  const a = peek(c),
    b = c.tokens[c.p + 1];
  return (a.text === "<" || a.text === ">") &&
    b?.text === a.text &&
    b.span.start === a.span.end
    ? a.text + b.text
    : undefined;
}
/** A type reference, nested no deeper than an expression may be. */
export function typeRef(c: Cursor): TypeRef {
  if (c.depth + 1 > 200)
    throw new ParseError(peek(c), "Type nesting exceeds 200");
  c.depth++;
  try {
    return typeRefAt(c);
  } finally {
    c.depth--;
  }
}
function typeRefAt(c: Cursor): TypeRef {
  if (is(c, "("))
    throw new ParseError(
      peek(c),
      "Tuples are not built in. Declare a record with named fields, for example type Pair = { first: Nat, second: String }",
    );
  const start = peek(c).span,
    name = qualified(c),
    args: TypeRef[] = [];
  if (eat(c, "<"))
    list(c, ">", () => {
      args.push(typeRef(c));
    });
  if (is(c, "["))
    throw new ParseError(
      peek(c),
      `Use List<${name}> for a list type instead of ${name}[]`,
    );
  if (is(c, "?"))
    throw new ParseError(
      peek(c),
      `Optional results use the built-in Option<${name}> (Some(value) or None). The '?' shorthand is not supported.`,
    );
  return { name, args, span: span(c, start) };
}
/** `take`, `borrow`, `borrow mut` or value passing. `mut` is a modifier only
 * when a name follows it, so a binding called `mut` still parses. */
function passMode(c: Cursor): PassMode {
  if (eat(c, "take")) return "take";
  if (!eat(c, "borrow")) return "value";
  const next = c.tokens[c.p + 1];
  if (is(c, "mut") && next?.kind === "id") {
    eat(c, "mut");
    return "borrow mut";
  }
  return "borrow";
}
export function args(c: Cursor): Arg[] {
  need(c, "(");
  const a: Arg[] = [];
  list(c, ")", () => {
    a.push({ mode: passMode(c), expr: expr(c) });
  });
  return a;
}
export function expr(c: Cursor, min = 0): Expr {
  if (++c.depth > 200)
    throw new ParseError(peek(c), "Expression nesting exceeds 200");
  if (["{", ";", ")", "]", ",", "}"].includes(peek(c).text)) {
    const token = peek(c);
    c.diagnostics.push(
      finding(
        "P002",
        "An expression is missing here. Enter a value or input name, or use an explicit unknown question.",
        token.span,
      ),
    );
    c.depth--;
    return {
      kind: "unknown",
      reason: "Missing expression",
      span: { ...token.span, end: token.span.start },
    };
  }
  const t = take(c);
  let e: Expr;
  if (t.kind === "int")
    e = { kind: "literal", value: BigInt(t.text), span: t.span };
  else if (t.kind === "duration")
    e = {
      kind: "literal",
      value: durationMs(t.text),
      duration: true,
      span: t.span,
    };
  else if (t.kind === "str") {
    let v: string;
    try {
      v = JSON.parse(t.text) as string;
    } catch {
      throw new ParseError(t, "Invalid string");
    }
    e = { kind: "literal", value: v, span: t.span };
  } else if (["true", "false", "unit"].includes(t.text))
    e = {
      kind: "literal",
      value: t.text === "unit" ? null : t.text === "true",
      span: t.span,
    };
  else if (t.text === "unknown")
    e = { kind: "unknown", reason: str(c), span: span(c, t.span) };
  else if (t.text === "await" && peek(c).kind === "id")
    throw new ParseError(
      t,
      `Describe this as a separate call statement, for example call ${peek(c).text}(input) as result; then use result. Model delayed outcomes with an event machine; JavaScript-style await is not supported.`,
    );
  else if (t.text === "!" || t.text === "-")
    e = { kind: "unary", op: t.text, expr: expr(c, 8), span: span(c, t.span) };
  else if (t.text === "(") {
    e = expr(c);
    need(c, ")");
    if (e.kind === "name" || e.kind === "call")
      e = { ...e, nameSpan: e.nameSpan ?? e.span };
    e = { ...e, span: span(c, t.span) };
  } else if (t.text === "[") {
    const items: Expr[] = [];
    list(c, "]", () => {
      items.push(expr(c));
    });
    e = { kind: "list", items, span: span(c, t.span) };
  } else if (t.text === "if") e = conditional(c, t.span);
  else if (t.text === "match") {
    const subject = expr(c),
      arms: ExprArm[] = [];
    need(c, "{");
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
      arms.push({
        tag,
        binding,
        ...(bindingSpan ? { bindingSpan } : {}),
        value: expr(c),
        span: span(c, start),
      });
      if (!eat(c, ",")) break;
    }
    need(c, "}");
    e = { kind: "match", expr: subject, arms, span: span(c, t.span) };
  } else if (
    (t.text === "all" || t.text === "any") &&
    is(c, "(") &&
    c.tokens[c.p + 1]?.kind === "id" &&
    c.tokens[c.p + 2]?.text === "in"
  ) {
    // Bounded machine quantifier: all(o in clients, expr).
    take(c);
    const binderStart = peek(c).span,
      name = id(c);
    need(c, "in");
    const size = expr(c);
    const binder = {
      name,
      nameSpan: binderStart,
      size,
      span: span(c, binderStart),
    };
    need(c, ",");
    const body = expr(c);
    need(c, ")");
    e = {
      kind: "quantifier",
      op: t.text,
      binder,
      body,
      span: span(c, t.span),
    };
  } else if (t.kind === "id") {
    let name = t.text;
    const segments: Span[] = [t.span];
    while (eat(c, ".")) {
      name += "." + id(c);
      segments.push(span(c, t.span));
    }
    if (is(c, "(")) {
      // A method called through a field: the receiver is the field path.
      const parts = name.split(".");
      let receiver: Expr | undefined;
      if (parts.length > 2) {
        receiver = { kind: "name", name: parts[0]!, span: t.span };
        for (let i = 1; i < parts.length - 1; i++)
          receiver = {
            kind: "field",
            base: receiver,
            name: parts[i]!,
            span: segments[i]!,
          };
      }
      e = {
        kind: "call",
        name,
        args: args(c),
        ...(receiver ? { receiver } : {}),
        span: span(c, t.span),
      };
    } else if (
      is(c, "{") &&
      ((c.tokens[c.p + 1]?.kind === "id" && c.tokens[c.p + 2]?.text === ":") ||
        c.tokens[c.p + 1]?.text === "..")
    ) {
      take(c);
      const fields: { name: string; value: Expr }[] = [];
      let base: Expr | undefined;
      list(c, "}", () => {
        if (base) throw new ParseError(peek(c), "..base must come last");
        if (eat(c, "..")) base = expr(c);
        else {
          const name = id(c);
          need(c, ":");
          fields.push({ name, value: expr(c) });
        }
      });
      e = {
        kind: "record",
        name,
        fields,
        ...(base ? { base } : {}),
        span: span(c, t.span),
      };
    } else {
      const parts = name.split(".");
      e = { kind: "name", name: parts[0]!, span: t.span };
      for (const n of parts.slice(1))
        e = { kind: "field", base: e, name: n, span: span(c, t.span) };
    }
  } else throw new ParseError(t, `Expected expression, found '${t.text}'`);
  while (true) {
    if (eat(c, ".")) {
      const name = id(c);
      // `x.f(a).m(b)`: a method called on the value so far.
      e = is(c, "(")
        ? {
            kind: "call",
            name: `${receiverText(e)}.${name}`,
            args: args(c),
            receiver: e,
            span: span(c, t.span),
          }
        : { kind: "field", base: e, name, span: span(c, t.span) };
      continue;
    }
    if (eat(c, "[")) {
      // `xs[i]`, or a slice `xs[a..b]` with either bound left out.
      const from = is(c, "..") ? null : expr(c);
      if (eat(c, "..")) {
        const to = is(c, "]") ? null : expr(c);
        need(c, "]");
        e = { kind: "slice", base: e, from, to, span: span(c, t.span) };
      } else {
        need(c, "]");
        e = { kind: "index", base: e, index: from!, span: span(c, t.span) };
      }
      continue;
    }
    const shift = shiftAt(c),
      op = shift ?? peek(c).text,
      prec = precedence[op];
    if (prec === undefined || prec < min) break;
    take(c);
    if (shift) take(c);
    const right = expr(c, prec + 1);
    e = { kind: "binary", op, left: e, right, span: span(c, t.span) };
  }
  c.depth--;
  return e;
}
/** `if test { a } else { b }`, after the `if`; `else if` chains. */
function conditional(c: Cursor, start: Expr["span"]): Expr {
  const test = expr(c);
  if (is(c, "then"))
    throw new ParseError(
      peek(c),
      "Write a conditional value as if condition { value } else { value }",
    );
  need(c, "{");
  const yes = expr(c);
  need(c, "}");
  need(c, "else");
  let no: Expr;
  if (is(c, "if")) no = conditional(c, take(c).span);
  else {
    need(c, "{");
    no = expr(c);
    need(c, "}");
  }
  return { kind: "if", test, yes, no, span: span(c, start) };
}
export function params(c: Cursor): Param[] {
  need(c, "(");
  const a: Param[] = [];
  list(c, ")", () => {
    const start = peek(c).span,
      mode = passMode(c),
      nameSpan = peek(c).span,
      name = id(c);
    if (is(c, "?"))
      throw new ParseError(
        peek(c),
        "Optional inputs use the built-in Option<T>, for example value: Option<Nat>. The '?' shorthand is not supported.",
      );
    need(c, ":");
    a.push({ mode, name, nameSpan, type: typeRef(c), span: span(c, start) });
  });
  return a;
}

/** How a method call's receiver reads in the call's name (`s.slice().contains`). */
function receiverText(e: Expr): string {
  switch (e.kind) {
    case "name":
      return e.name;
    case "field":
      return `${receiverText(e.base)}.${e.name}`;
    case "call":
      return `${e.name}()`;
    case "index":
    case "slice":
      return `${receiverText(e.base)}[]`;
    default:
      return "(…)";
  }
}
