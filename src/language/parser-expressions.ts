// SPDX-License-Identifier: MIT
import { finding } from "../shared/identity.js";
import type { Expr, Arg, TypeRef, Param } from "./ast.js";
import { ParseError, type Cursor } from "./parser-cursor.js";
const precedence: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
};
export function typeRef(c: Cursor): TypeRef {
  const start = c.peek().span,
    name = c.qualified(),
    args: TypeRef[] = [];
  if (c.eat("<"))
    c.list(">", () => {
      args.push(typeRef(c));
    });
  if (c.is("["))
    throw new ParseError(
      c.peek(),
      `Use List<${name}> for a list type instead of ${name}[]`,
    );
  if (c.is("?"))
    throw new ParseError(
      c.peek(),
      `Optional results use an explicit outcome type, for example type MaybeValue = None | Some(${name}); then return MaybeValue. The '?' shorthand is not supported.`,
    );
  return { name, args, span: c.span(start) };
}
export function args(c: Cursor): Arg[] {
  c.need("(");
  const a: Arg[] = [];
  c.list(")", () => {
    const mode = c.eat("take") ? "take" : c.eat("borrow") ? "borrow" : "value";
    a.push({ mode, expr: expr(c) });
  });
  return a;
}
export function expr(c: Cursor, min = 0): Expr {
  if (++c.depth > 200)
    throw new ParseError(c.peek(), "Expression nesting exceeds 200");
  if (["{", ";", ")", "]", ",", "}"].includes(c.peek().text)) {
    const token = c.peek();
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
  const t = c.take();
  let e: Expr;
  if (t.kind === "int")
    e = { kind: "literal", value: BigInt(t.text), span: t.span };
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
    e = { kind: "unknown", reason: c.str(), span: c.span(t.span) };
  else if (t.text === "await" && c.peek().kind === "id")
    throw new ParseError(
      t,
      `Describe this as a separate call statement, for example call ${c.peek().text}(input) as result; then use result. Model delayed outcomes with an event machine; JavaScript-style await is not supported.`,
    );
  else if (t.text === "!" || t.text === "-")
    e = { kind: "unary", op: t.text, expr: expr(c, 7), span: c.span(t.span) };
  else if (t.text === "(") {
    e = expr(c);
    c.need(")");
    e = { ...e, span: c.span(t.span) };
  } else if (t.text === "[") {
    const items: Expr[] = [];
    c.list("]", () => {
      items.push(expr(c));
    });
    e = { kind: "list", items, span: c.span(t.span) };
  } else if (t.kind === "id") {
    let name = t.text;
    while (c.eat(".")) name += "." + c.id();
    if (c.is("("))
      e = { kind: "call", name, args: args(c), span: c.span(t.span) };
    else if (
      c.is("{") &&
      c.tokens[c.p + 1]?.kind === "id" &&
      c.tokens[c.p + 2]?.text === ":"
    ) {
      c.take();
      const fields: { name: string; value: Expr }[] = [];
      c.list("}", () => {
        const name = c.id();
        c.need(":");
        fields.push({ name, value: expr(c) });
      });
      e = { kind: "record", name, fields, span: c.span(t.span) };
    } else {
      const parts = name.split(".");
      e = { kind: "name", name: parts[0]!, span: t.span };
      for (const n of parts.slice(1))
        e = { kind: "field", base: e, name: n, span: c.span(t.span) };
    }
  } else throw new ParseError(t, `Expected expression, found '${t.text}'`);
  while (true) {
    if (c.eat(".")) {
      e = { kind: "field", base: e, name: c.id(), span: c.span(t.span) };
      continue;
    }
    const op = c.peek().text,
      prec = precedence[op];
    if (prec === undefined || prec < min) break;
    c.take();
    const right = expr(c, prec + 1);
    e = { kind: "binary", op, left: e, right, span: c.span(t.span) };
  }
  c.depth--;
  return e;
}
export function params(c: Cursor): Param[] {
  c.need("(");
  const a: Param[] = [];
  c.list(")", () => {
    const start = c.peek().span,
      mode = c.eat("take") ? "take" : c.eat("borrow") ? "borrow" : "value",
      name = c.id();
    if (c.is("?"))
      throw new ParseError(
        c.peek(),
        "Optional inputs use an explicit outcome type, for example type MaybeValue = None | Some(Nat); then value: MaybeValue. The '?' shorthand is not supported.",
      );
    c.need(":");
    a.push({ mode, name, type: typeRef(c), span: c.span(start) });
  });
  return a;
}
