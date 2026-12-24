// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Minified code: functions whose bodies are left out of the graph. A bundle
 * has more symbols and links than all of a project's own code, nearly all
 * between names of one letter, and what other files use of it stands outside
 * its functions. The compiler still reads the file whole.
 */
export const MINIFIED =
  "functions on very long lines, as minified code has, and what is inside them is not in the graph";

/** In a shorter file nothing is left out: it costs little. */
const LEAST_LENGTH = 20_000;
/** The characters of code from which on a line is not one a person reads. In
 * bundles nearly every function begins on a longer one; compilers and some
 * people write lines of up to 1,500. */
const LONG_LINE = 2_000;

/**
 * Whether a node is the body of a function that is left out: it begins on a
 * very long line. That is asked of each function, not of the file, as there
 * can be a line of data in a file that people write. Neither the body nor
 * what is under it is a symbol or has links.
 */
export function isLeftOut(node: ts.Node): boolean {
  if (
    !node.parent ||
    !ts.isFunctionLike(node.parent) ||
    (node.parent as { body?: ts.Node }).body !== node
  )
    return false;
  const file = node.getSourceFile();
  if (file.text.length <= LEAST_LENGTH) return false;
  const start = node.getStart(file);
  const { line } = file.getLineAndCharacterOfPosition(start);
  const lines = file.getLineStarts();
  const length = (lines[line + 1] ?? file.text.length) - lines[line]!;
  return length > LONG_LINE && codeOnLines(file)[line]! > LONG_LINE;
}

const counted = new WeakMap<ts.SourceFile, readonly number[]>();

/**
 * How many characters of code each line has: its tokens but for strings,
 * templates, regular expressions and JSX text, so neither these nor comments
 * make a line long.
 */
function codeOnLines(file: ts.SourceFile): readonly number[] {
  const known = counted.get(file);
  if (known) return known;
  const starts = file.getLineStarts();
  const code = starts.map(() => 0);
  let line = 0;
  const add = (start: number, end: number) => {
    while (starts[line + 1]! <= start) line++;
    code[line]! += end - start;
  };
  const { text, languageVariant } = file;
  const { Latest } = ts.ScriptTarget;
  const scanner = ts.createScanner(Latest, true, languageVariant, text);
  // The tokens that have no node, such as brackets and commas.
  const between = (from: number, to: number) => {
    if (from >= to) return;
    scanner.resetTokenState(from);
    while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
      if (scanner.getTokenStart() >= to) return;
      add(scanner.getTokenStart(), scanner.getTokenEnd());
    }
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateLiteralToken(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isJsxText(node)
    )
      return;
    let at = node.getStart(file);
    if (ts.isToken(node)) return add(at, node.end);
    ts.forEachChild(node, (child) => {
      between(at, child.getStart(file));
      visit(child);
      at = child.end;
    });
    between(at, node.end);
  };
  visit(file);
  counted.set(file, code);
  return code;
}
