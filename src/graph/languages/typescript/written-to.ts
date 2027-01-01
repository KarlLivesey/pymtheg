// SPDX-License-Identifier: MIT
// What is written to. The compiler's own answer stops at an assertion:
// `(x as T) = v` runs as `x = v`, and says nothing of a write to `x`.
import ts from "typescript";

const { getAssignmentTargetKind } = ts as unknown as {
  getAssignmentTargetKind?: (node: ts.Node) => number;
};
if (!getAssignmentTargetKind)
  throw Error("The pinned TypeScript compiler no longer tells what is written");

/** `node` with the brackets, assertions and `!` around it. */
export function wrapped(node: ts.Node): ts.Node {
  let at = node;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    ts.isAsExpression(at.parent) ||
    ts.isSatisfiesExpression(at.parent) ||
    ts.isNonNullExpression(at.parent) ||
    ts.isTypeAssertionExpression(at.parent)
  )
    at = at.parent;
  return at;
}
/** What the compiler itself takes `node` for where it follows a variable: a
 * value given, an update, or no write, as one behind an assertion is. */
export const followedAs = (node: ts.Node): "given" | "updated" | undefined =>
  ([undefined, "given", "updated"] as const)[getAssignmentTargetKind(node)];
/** The compiler's kind of write to `node`, 0 for none: also an update, a
 * pattern's part and the variable of a loop. */
export const writeKind = (node: ts.Node): number =>
  getAssignmentTargetKind(node) || getAssignmentTargetKind(wrapped(node));

const GIVES = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);
/** The value an assignment gives `node` as it is: `x = v`, and `x ??= v`,
 * which can leave what was there. Undefined for any other write, and in a
 * pattern: `v` in `({ a: x = v } = o)` is given only where `o` has none. */
export function valueGiven(node: ts.Node): ts.Expression | undefined {
  const left = wrapped(node),
    { parent } = left;
  return ts.isBinaryExpression(parent) &&
    parent.left === left &&
    GIVES.has(parent.operatorToken.kind) &&
    !writeKind(parent)
    ? parent.right
    : undefined;
}
/** The same for `x = v` alone. */
export const valueAssigned = (node: ts.Node): ts.Expression | undefined => {
  const value = valueGiven(node);
  return value &&
    (value.parent as ts.BinaryExpression).operatorToken.kind ===
      ts.SyntaxKind.EqualsToken
    ? value
    : undefined;
};
/** The value a pattern gives `node` where there is no other: one of two. */
export function defaultGiven(node: ts.Node): ts.Expression | undefined {
  const left = wrapped(node),
    { parent } = left;
  return ts.isBinaryExpression(parent) &&
    parent.left === left &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    writeKind(parent)
    ? parent.right
    : undefined;
}
