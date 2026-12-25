// SPDX-License-Identifier: MIT
// Where a place that code writes to or reads starts, and the names from there:
// `flow.parser.yy` is "parser.yy" of `flow`. Read from syntax alone.
import ts from "typescript";

/** An expression without what only brackets it or hides its type. */
export const plain = (expression: ts.Expression): ts.Expression => {
  let at = expression;
  for (;;)
    if (
      ts.isParenthesizedExpression(at) ||
      ts.isNonNullExpression(at) ||
      ts.isSatisfiesExpression(at) ||
      ((ts.isAsExpression(at) || ts.isTypeAssertionExpression(at)) &&
        at.type.kind === ts.SyntaxKind.AnyKeyword)
    )
      at = at.expression;
    else return at;
};

/** What `a.b.c` starts from, and the names after it; those of `this` say so. */
export function accessPath(node: ts.PropertyAccessExpression): {
  root: ts.Expression;
  names: string[];
} {
  const names: string[] = [];
  let root: ts.Expression = node;
  while (ts.isPropertyAccessExpression(root)) {
    names.unshift(root.name.text);
    root = plain(root.expression);
  }
  if (root.kind === ts.SyntaxKind.ThisKeyword) names.unshift("this");
  return { root, names };
}

/** The class whose instance `this` is, past arrow functions; undefined for
 * anything else. */
export function classOfThis(
  node: ts.Node,
): ts.ClassLikeDeclaration | undefined {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
  let at = node;
  while (
    at.parent &&
    !ts.isClassLike(at.parent) &&
    (!ts.isFunctionLike(at.parent) ||
      ts.isArrowFunction(at.parent) ||
      ts.isClassLike(at.parent.parent))
  )
    at = at.parent;
  const holder = at.parent;
  return holder &&
    ts.isClassLike(holder) &&
    !(
      ts.getCombinedModifierFlags(at as ts.Declaration) &
      ts.ModifierFlags.Static
    )
    ? holder
    : undefined;
}
