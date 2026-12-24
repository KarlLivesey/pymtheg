// SPDX-License-Identifier: MIT
// Which declarations are functions with an untyped parameter, or objects that
// can hold one, read from syntax.
import ts from "typescript";

/** A name that only imports, exports or declares. */
export const isImporting = (name: ts.Node): boolean =>
  ts.isImportSpecifier(name.parent) ||
  ts.isImportClause(name.parent) ||
  ts.isNamespaceImport(name.parent) ||
  ts.isImportEqualsDeclaration(name.parent) ||
  ts.isExportSpecifier(name.parent) ||
  ts.isExportAssignment(name.parent) ||
  ts.isNamespaceExport(name.parent);

const untyped = (fn: ts.SignatureDeclaration) =>
  fn.parameters.some(
    ({ type, dotDotDotToken }) =>
      !dotDotDotToken && (!type || type.kind === ts.SyntaxKind.AnyKeyword),
  );
const inner = (expression: ts.Expression | undefined) => {
  let at = expression;
  while (
    at &&
    (ts.isParenthesizedExpression(at) ||
      ts.isAsExpression(at) ||
      ts.isSatisfiesExpression(at))
  )
    at = at.expression;
  return at;
};
/** Whether a declaration is a function by name that may be asked about. */
export const isAsked = (node: ts.Node): boolean => {
  if (ts.isFunctionDeclaration(node)) return !!node.body && untyped(node);
  if (!ts.isVariableDeclaration(node) || node.type) return false;
  const value = inner(node.initializer);
  return (
    !!value &&
    (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) &&
    untyped(value)
  );
};
/** The name of a declaration under which its file can use such a function: the
 * function's own, or that of an object or a namespace that can hold it. */
export function askedName(node: ts.Node): string | undefined {
  const holds =
    isAsked(node) ||
    (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)) ||
    (ts.isVariableDeclaration(node) &&
      inner(node.initializer)?.kind === ts.SyntaxKind.ObjectLiteralExpression);
  const name = holds && ts.getNameOfDeclaration(node as ts.Declaration);
  return name && ts.isIdentifier(name) ? name.text : undefined;
}

/** Whether code can use a function here and not write its name: by a text
 * that is run, a `with`, or the function that is running. */
export const namesUnseenBy = (node: ts.Node): boolean =>
  ts.isWithStatement(node) ||
  (ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "eval") ||
  (ts.isPropertyAccessExpression(node) &&
    node.name.text === "callee" &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "arguments");

/** The value a name written in an expression has in its file, by the scopes
 * around it. Undefined: none, or the scopes alone do not say. */
export function localValue(name: ts.Identifier): ts.Symbol | undefined {
  let from: ts.Node = name;
  for (let at = name.parent; at; from = at, at = at.parent) {
    // What a namespace exports is not among its locals.
    if (ts.isModuleDeclaration(at)) return undefined;
    const { locals } = at as { locals?: ReadonlyMap<ts.__String, ts.Symbol> };
    const symbol = locals?.get(name.escapedText);
    if (
      !symbol ||
      !(symbol.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias))
    )
      continue;
    // A parameter's default does not see what the body declares.
    return ts.isParameter(from) && !symbol.declarations?.every(ts.isParameter)
      ? undefined
      : symbol;
  }
  return undefined;
}
