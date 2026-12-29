// SPDX-License-Identifier: MIT
import { lex } from "./lexer.js";
import { finding, type Finding } from "../shared/identity.js";
import type { Decl, Parsed } from "./ast.js";
import {
  createCursor,
  ParseError,
  declarationStarts,
  eat,
  need,
  peek,
  span,
  str,
} from "./parser-cursor.js";
import { lineOf, lineStarts } from "../shared/lines.js";
import { declaration } from "./parser-declarations.js";
export function parse(
  file: string,
  source: string,
): Parsed & { diagnostics: Finding[]; tokenCount: number } {
  const { tokens, diagnostics } = lex(file, source);
  const c = createCursor(tokens, diagnostics);
  const declarations: Decl[] = [],
    imports: Parsed["imports"] = [];
  let lines: number[] | undefined;
  const line = (offset: number) =>
    lineOf((lines ??= lineStarts(source)), offset);
  while (peek(c).kind !== "eof") {
    const before = c.p;
    try {
      if (eat(c, "import")) {
        const start = tokens[c.p - 1]!.span,
          path = str(c);
        need(c, ";");
        imports.push({ path, span: span(c, start) });
      } else {
        const d = declaration(c, file);
        declarations.push(d);
        // Members are ordinary op declarations named Owner.member, so every
        // analysis reads their contracts like any other operation.
        if (d.kind === "interface" || d.kind === "impl")
          declarations.push(...d.members);
      }
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      c.depth = 0;
      // It stopped at the word that begins the next part: that one is read.
      if (
        c.p - 1 > before &&
        tokens[c.p - 1] === e.token &&
        declarationStarts.includes(e.token.text)
      )
        c.p--;
      if (c.p === before) c.p++;
      while (
        peek(c).kind !== "eof" &&
        !declarationStarts.includes(peek(c).text)
      )
        c.p++;
      diagnostics.push(
        finding("P002", e.message, e.token.span, "error", [], [], {
          kind: "not-read",
          from: line(tokens[before]!.span.start),
          to: line(tokens[c.p - 1]!.span.end - 1),
          at: line(
            (e.token.kind === "eof" ? tokens[c.p - 1]! : e.token).span.start,
          ),
          ...(e.missing && { missing: e.missing }),
        }),
      );
    }
  }
  // Beside what was lost there is nothing that could have been checked.
  if (!declarations.length && !imports.length)
    for (const { about } of diagnostics)
      if (about?.kind === "not-read") about.isAll = true;
  return { declarations, imports, diagnostics, tokenCount: tokens.length };
}
