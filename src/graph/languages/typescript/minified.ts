// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Minified code: a file whose function bodies are left out of the graph. A
 * bundle has more symbols and links than all of a project's own code, nearly
 * all between names of one letter, and what other files use of it stands
 * outside its functions. The compiler still reads the file whole.
 */
export const MINIFIED =
  "minified code: what is inside its function bodies is not in the graph";

/** A shorter file costs little, minified or not. */
const LEAST_LENGTH = 20_000;
/** The characters of code on a line, on average, from which on it is. */
const LONG_LINE = 500;

const known = new WeakMap<ts.SourceFile, boolean>();

/**
 * Whether a file is minified, by its text alone: very long lines. Embedded
 * data makes long lines in ordinary code, and so do comments: neither they
 * nor the text of strings, templates and regular expressions count.
 */
export function isMinified(file: ts.SourceFile): boolean {
  let minified = known.get(file);
  if (minified === undefined) known.set(file, (minified = hasLongLines(file)));
  return minified;
}

function hasLongLines(file: ts.SourceFile): boolean {
  const most = file.getLineStarts().length * LONG_LINE;
  let code = file.text.length;
  if (code <= LEAST_LENGTH || code <= most) return false;
  const count = (node: ts.Node, parent: number): void => {
    const start = node.getStart(file);
    // What stands before a parent's first token has been counted with it.
    if (node.pos !== parent) code -= start - node.pos;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isJsxText(node)
    )
      code -= node.end - start;
    ts.forEachChild(node, (child) => count(child, node.pos));
  };
  count(file, -1);
  return code > most;
}

/** Whether a node is a function's body in a minified file: neither it nor
 * what is under it is a symbol or has links. */
export const isLeftOut = (node: ts.Node): boolean =>
  !!node.parent &&
  ts.isFunctionLike(node.parent) &&
  (node.parent as { body?: ts.Node }).body === node &&
  isMinified(node.getSourceFile());

/** Whether a node is in such a body. */
export function isInLeftOut(node: ts.Node): boolean {
  if (!isMinified(node.getSourceFile())) return false;
  for (let at = node; at.parent; at = at.parent) if (isLeftOut(at)) return true;
  return false;
}
