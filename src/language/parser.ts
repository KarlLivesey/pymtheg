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
import { declaration } from "./parser-declarations.js";
export function parse(
  file: string,
  source: string,
): Parsed & { diagnostics: Finding[]; tokenCount: number } {
  const { tokens, diagnostics } = lex(file, source);
  const c = createCursor(tokens, diagnostics);
  const declarations: Decl[] = [],
    imports: Parsed["imports"] = [];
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
      diagnostics.push(finding("P002", e.message, e.token.span));
      c.depth = 0;
      if (c.p === before) c.p++;
      while (
        peek(c).kind !== "eof" &&
        !declarationStarts.includes(peek(c).text)
      )
        c.p++;
    }
  }
  return { declarations, imports, diagnostics, tokenCount: tokens.length };
}
