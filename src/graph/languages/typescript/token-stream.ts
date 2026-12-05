// SPDX-License-Identifier: MIT
/** The token stream requirement-link fingerprints hash for a TypeScript or
 * JavaScript file (see src/graph/token-fingerprint.ts).
 *
 * One rule over the compiler's syntax tree: every node in source order gives
 * its kind name; a node without children (identifier, literal, keyword,
 * operator) adds its value, which for literals is the literal's contents, not
 * its spelling. Braces between children are recorded so the signature/body
 * split matches the other languages. Whitespace, comments, JSDoc, semicolons,
 * trailing commas and quote style are not nodes or values, so a formatter run
 * leaves the stream unchanged; an edit inside a literal changes it. */
import ts from "typescript";
import type { TokenStream } from "../../token-fingerprint.js";

export function typescriptTokens(
  file: ts.SourceFile,
  restore: (text: string) => string,
): TokenStream {
  const stream: TokenStream = { starts: [], ends: [], values: [] };
  const text = file.text;
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    file.languageVariant,
    text,
  );
  const push = (start: number, end: number, value: string) => {
    stream.starts.push(start);
    stream.ends.push(end);
    stream.values.push(value);
  };
  // Braces in the text between two children (or a node's edges).
  const braces = (from: number, to: number) => {
    if (from >= to) return;
    scanner.resetTokenState(from);
    for (;;) {
      const kind = scanner.scan();
      const start = scanner.getTokenStart();
      if (kind === ts.SyntaxKind.EndOfFileToken || start >= to) return;
      if (
        kind === ts.SyntaxKind.OpenBraceToken ||
        kind === ts.SyntaxKind.CloseBraceToken
      )
        push(
          start,
          start + 1,
          kind === ts.SyntaxKind.OpenBraceToken ? "{" : "}",
        );
    }
  };
  const visit = (node: ts.Node) => {
    const start = node.getStart(file);
    const kind = ts.SyntaxKind[node.kind]!;
    const entry = stream.values.length;
    push(start, node.end, kind);
    let position = start;
    let children = 0;
    ts.forEachChild(node, (child) => {
      children++;
      braces(position, child.getStart(file));
      visit(child);
      position = child.end;
    });
    if (children) {
      braces(position, node.end);
      return;
    }
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
      stream.values[entry] = `${kind}:${restore(node.text)}`;
    else if (
      node.kind >= ts.SyntaxKind.FirstLiteralToken &&
      node.kind <= ts.SyntaxKind.LastTemplateToken
    )
      stream.values[entry] = `${kind}:${(node as ts.LiteralLikeNode).text}`;
    else if (!ts.isTokenKind(node.kind)) braces(start, node.end); // e.g. `{}`
  };
  ts.forEachChild(file, visit);
  return stream;
}
