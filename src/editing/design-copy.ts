// SPDX-License-Identifier: MIT
/** A design with edits made on a copy: what it says then, and what the check
 * finds in it that it did not find before. */
import { analyseSnapshot } from "../analysis/index.js";
import { nodeKey } from "../language/ast.js";
import { lex } from "../language/lexer.js";
import { parse } from "../language/parser.js";
import type { Source } from "../language/project.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { lineOf, lineStarts } from "../shared/lines.js";
import type { SourceChange } from "./source-edit.js";

export const noName =
  "A name begins with a letter or _, and has only letters, digits and _.";
/** It may still be a word of the language: that its place decides. */
export function isName(file: string, text: string): boolean {
  const [name, end] = lex(file, text).tokens;
  return (
    name?.kind === "id" &&
    name.text === text &&
    end?.kind === "eof" &&
    text !== "_"
  );
}

export function copyWith(
  ir: ProjectIR,
  source: Source,
  edits: readonly SourceChange[],
) {
  const { file } = source,
    inOrder = [...edits].sort((a, b) => a.span.start - b.span.start);
  /** Where a place of the design is in the copy. */
  const moved = (span: Span): Span => {
    if (span.file !== file) return span;
    const by = (offset: number) =>
      inOrder
        .filter((edit) => edit.span.start < offset)
        .reduce(
          (n, { before, text }) => n + text.length - before.length,
          offset,
        );
    return { ...span, start: by(span.start), end: by(span.end) };
  };
  let text = source.text;
  for (const { span, text: put } of [...inOrder].reverse())
    text = text.slice(0, span.start) + put + text.slice(span.end);
  const parsed = parse(file, text),
    lines = lineStarts(text);
  const copy: Source = { ...source, text, lines, parsed };
  return {
    inOrder,
    moved,
    unread: parsed.diagnostics[0],
    lineOf: (span: Span) =>
      span.file === file ? lineOf(lines, span.start) : undefined,
    check: () =>
      analyseSnapshot({
        ...ir.snapshot,
        sources: ir.snapshot.sources.map((one) =>
          one === source ? copy : one,
        ),
      }),
  };
}

/** What `after` has at a place where `before` has nothing of that kind, or
 * less of it: a warning counts as an error does. */
export function newFindings(
  before: readonly Finding[],
  after: readonly Finding[],
  moved: (span: Span) => Span,
): Finding[] {
  const key = (code: string, span: Span) => `${code} ${nodeKey(span)}`,
    left = new Map<string, number>();
  for (const { code, span } of before) {
    const at = key(code, moved(span));
    left.set(at, (left.get(at) ?? 0) + 1);
  }
  return after.filter(({ code, span }) => {
    const at = key(code, span),
      n = left.get(at) ?? 0;
    left.set(at, n - 1);
    return n <= 0;
  });
}
