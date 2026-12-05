// SPDX-License-Identifier: MIT
import type { Token } from "./lexer.js";
import type { Span, Finding } from "../shared/identity.js";

export const declarationStarts = [
  "import",
  "type",
  "resource",
  "op",
  "rule",
  "flow",
  "machine",
];
const semicolonBoundaries = new Set([
  ...declarationStarts,
  "let",
  "call",
  "return",
  "propagate",
  "if",
  "match",
  "for",
  "retry",
  "assert",
  "own",
  "move",
  "transition",
  "unknown",
  "state",
  "event",
  "invariant",
  "initial",
  "terminal",
  "}",
  "<eof>",
]);

export class ParseError extends Error {
  constructor(
    readonly token: Token,
    message: string,
  ) {
    super(message);
  }
}

/** Position in one file's token stream, with the parser's nesting depth. */
export class Cursor {
  p = 0;
  depth = 0;
  constructor(
    readonly tokens: Token[],
    readonly diagnostics: Finding[],
  ) {}
  peek(): Token {
    return this.tokens[this.p]!;
  }
  take(): Token {
    return this.tokens[this.p++]!;
  }
  is(s: string): boolean {
    return this.peek().text === s;
  }
  eat(s: string): boolean {
    return this.is(s) ? (this.take(), true) : false;
  }
  need(s: string): Token {
    if (!this.is(s)) {
      const previous = this.tokens[this.p - 1];
      if (s === ";" && previous && semicolonBoundaries.has(this.peek().text))
        throw new ParseError(
          { ...previous, span: { ...previous.span, start: previous.span.end } },
          `Expected ';' after '${previous.text}'. Add ';' at the highlighted position to finish this statement or declaration.`,
        );
      throw new ParseError(
        this.peek(),
        `Expected '${s}', found '${this.peek().text}'`,
      );
    }
    return this.take();
  }
  id(): string {
    if (this.peek().kind !== "id")
      throw new ParseError(this.peek(), "Expected identifier");
    return this.take().text;
  }
  qualified(): string {
    let n = this.id();
    while (this.eat(".")) n += "." + this.id();
    return n;
  }
  str(): string {
    const t = this.take();
    if (t.kind !== "str") throw new ParseError(t, "Expected quoted string");
    try {
      return JSON.parse(t.text) as string;
    } catch {
      throw new ParseError(t, "Invalid string");
    }
  }
  /** From `start` to the end of the last consumed token. */
  span(start: Span): Span {
    return {
      ...start,
      end: this.tokens[Math.max(0, this.p - 1)]!.span.end,
    };
  }
  list(end: string, f: () => void): void {
    if (!this.is(end)) {
      f();
      while (this.eat(",")) f();
    }
    this.need(end);
  }
  names(): string[] {
    const a = [this.qualified()];
    while (this.eat(",")) a.push(this.qualified());
    return a;
  }
}
