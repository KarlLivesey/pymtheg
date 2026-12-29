// SPDX-License-Identifier: MIT
import type { Token } from "./lexer.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { wildcard } from "./ast.js";

export const declarationStarts = [
  "import",
  "type",
  "resource",
  "op",
  "rule",
  "flow",
  "machine",
  "interface",
  "impl",
];
const statementStarts = new Set([
  "let",
  "call",
  "return",
  "propagate",
  "if",
  "match",
  "for",
  "while",
  "retry",
  "parallel",
  "assert",
  "own",
  "move",
  "transition",
  "unknown",
]);
const semicolonBoundaries = new Set([
  ...declarationStarts,
  ...statementStarts,
  "state",
  "event",
  "invariant",
  "eventually",
  "fair",
  "clock",
  "timer",
  "initial",
  "terminal",
  "}",
  "<eof>",
]);

export class ParseError extends Error {
  constructor(
    readonly token: Token,
    message: string,
    /** The one sign that is surely missing, in words. */
    readonly missing?: string,
  ) {
    super(message);
  }
}

/** Position in one file's token stream, with the parser's nesting depth. */
export interface Cursor {
  p: number;
  depth: number;
  readonly tokens: Token[];
  readonly diagnostics: Finding[];
}
export function createCursor(tokens: Token[], diagnostics: Finding[]): Cursor {
  return { p: 0, depth: 0, tokens, diagnostics };
}
export function peek(c: Cursor): Token {
  return c.tokens[c.p]!;
}
/** The next word; at the end of the text that is there again and again. */
export function take(c: Cursor): Token {
  const token = peek(c);
  if (token.kind !== "eof") c.p++;
  return token;
}
export function is(c: Cursor, s: string): boolean {
  return peek(c).text === s;
}
export function eat(c: Cursor, s: string): boolean {
  return is(c, s) ? (take(c), true) : false;
}
export function need(c: Cursor, s: string): Token {
  if (!is(c, s)) {
    const previous = c.tokens[c.p - 1];
    if (s === ";" && previous && semicolonBoundaries.has(peek(c).text))
      throw new ParseError(
        { ...previous, span: { ...previous.span, start: previous.span.end } },
        `Expected ';' after '${previous.text}'. Add ';' at the highlighted position to finish this statement or declaration.`,
        `a “;” is missing after “${previous.text}”`,
      );
    const { kind, text } = peek(c);
    throw new ParseError(
      peek(c),
      `Expected '${s}', found '${text}'`,
      s === "}" && kind === "eof"
        ? "a “}” is missing at the end"
        : s === "{" && statementStarts.has(text)
          ? `a “{” is missing before “${text}”`
          : undefined,
    );
  }
  return take(c);
}
export function id(c: Cursor): string {
  if (peek(c).kind !== "id" || peek(c).text === wildcard)
    throw new ParseError(peek(c), "Expected identifier");
  return take(c).text;
}
export function qualified(c: Cursor): string {
  let n = id(c);
  while (eat(c, ".")) n += "." + id(c);
  return n;
}
export function str(c: Cursor): string {
  const t = take(c);
  if (t.kind !== "str") throw new ParseError(t, "Expected quoted string");
  try {
    return JSON.parse(t.text) as string;
  } catch {
    throw new ParseError(t, "Invalid string");
  }
}
/** From `start` to the end of the last consumed token. */
export function span(c: Cursor, start: Span): Span {
  return {
    ...start,
    end: c.tokens[Math.max(0, c.p - 1)]!.span.end,
  };
}
export function list(c: Cursor, end: string, f: () => void): void {
  if (!is(c, end)) {
    f();
    while (eat(c, ",")) f();
  }
  need(c, end);
}
export function names(c: Cursor): string[] {
  const a = [qualified(c)];
  while (eat(c, ",")) a.push(qualified(c));
  return a;
}
