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

/** Whether a file can have functions whose bodies are left out: it is long,
 * and so is a line of it. Asked once, before each of its nodes is. */
export function mayLeaveOut({ text }: ts.SourceFile): boolean {
  if (text.length <= LEAST_LENGTH) return false;
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf("\n", start);
    if ((end < 0 ? text.length : end) - start > LONG_LINE) return true;
    if (end < 0) return false;
    start = end + 1;
  }
  return false;
}

/**
 * Whether a node of such a file is the body of a function that is left out:
 * it begins on a very long line. That is asked of each function, not of the
 * file: people write files with one such line in them. Neither the body nor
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
  const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
  return codeOnLines(file)[line]! > LONG_LINE;
}

const counted = new WeakMap<ts.SourceFile, readonly number[]>();

/**
 * How many characters of code each line has: its tokens but for strings,
 * templates, regular expressions, JSX text and data, which is a list or an
 * object with no function in it. None of these make a line long, nor do
 * comments.
 */
function codeOnLines(file: ts.SourceFile): readonly number[] {
  const known = counted.get(file);
  if (known) return known;
  const tokens: { start: number; length: number }[] = [];
  const add = (start: number, end: number) =>
    void tokens.push({ start, length: end - start });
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
  /** Adds a node's tokens; whether there is a function in it. */
  const visit = (node: ts.Node): boolean => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateLiteralToken(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isJsxText(node)
    )
      return false;
    let at = node.getStart(file);
    if (ts.isToken(node)) {
      add(at, node.end);
      return false;
    }
    const before = tokens.length;
    let hasFunction = ts.isFunctionLike(node);
    ts.forEachChild(node, (child) => {
      between(at, child.getStart(file));
      if (visit(child)) hasFunction = true;
      at = child.end;
    });
    between(at, node.end);
    if (
      !hasFunction &&
      (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node))
    )
      tokens.length = before;
    return hasFunction;
  };
  visit(file);
  const starts = file.getLineStarts();
  const code = starts.map(() => 0);
  let line = 0;
  for (const { start, length } of tokens) {
    while (starts[line + 1]! <= start) line++;
    code[line]! += length;
  }
  counted.set(file, code);
  return code;
}
