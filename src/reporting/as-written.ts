// SPDX-License-Identifier: MIT
import { lex } from "../language/lexer.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Span } from "../shared/identity.js";

/** What stands there in the design, on one line: letter for letter, only
 * between two words a break of the line goes, with any comment there. */
export function asWritten(ir: ProjectIR, span: Span): string {
  const text = (
    ir.snapshot.sources.find(({ file }) => file === span.file)?.text ?? ""
  ).slice(span.start, span.end);
  if (!text.includes("\n")) return text;
  let end = 0;
  return lex(span.file, text)
    .tokens.filter(({ kind }) => kind !== "eof")
    .map(({ span: at }) => {
      const gap = text.slice(end, at.start);
      end = at.end;
      return (gap.includes("\n") ? " " : gap) + text.slice(at.start, at.end);
    })
    .join("");
}
