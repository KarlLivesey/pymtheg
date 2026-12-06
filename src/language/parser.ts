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
import { declarations as parseDeclarations } from "./parser-declarations.js";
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
      } else declarations.push(...parseDeclarations(c, file));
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
