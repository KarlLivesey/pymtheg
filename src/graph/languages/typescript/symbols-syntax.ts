// SPDX-License-Identifier: MIT
import ts from "typescript";

/** Purely syntactic tests and shapes behind symbol anchors (symbols.ts). */
export const isJsFile = (file: ts.SourceFile) =>
  /\.(c|m)?jsx?$/.test(file.fileName);

/** Identifier or dotted identifier chain: the compiler treats these as aliases in export positions. */
export const isEntityName = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) ||
  (ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.name) &&
    isEntityName(node.expression));

/** A name, `this`, `super`, or a member chain of them (a call's spelled callee). */
export const isEntityChain = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) ||
  node.kind === ts.SyntaxKind.ThisKeyword ||
  node.kind === ts.SyntaxKind.SuperKeyword ||
  (ts.isPropertyAccessExpression(node) && isEntityChain(node.expression)) ||
  (ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression) &&
    isEntityChain(node.expression));

export function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  )
    current = current.expression;
  return current;
}
export const isStatementContainer = (node: ts.Node | undefined) =>
  !!node && (ts.isSourceFile(node) || ts.isModuleBlock(node));
export const isFunctionLike = (expression: ts.Expression | undefined) =>
  !!expression &&
  (ts.isArrowFunction(unwrap(expression)) ||
    ts.isFunctionExpression(unwrap(expression)));

export function isRequireCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0]!)
  );
}

/**
 * A `require("literal")` call in a JavaScript file. Locally bound `require`
 * names never reach the compiler (rename.ts renames them), so every remaining
 * one is the CommonJS loader or a `createRequire` result.
 */
export const isCommonJsRequire = (node: ts.Node): boolean =>
  isRequireCall(node) && isJsFile(node.getSourceFile());
/** The require call a variable is initialised from (`require(x)`, `require(x).y`), if any. */
export function requireInitializer(
  declaration: ts.VariableDeclaration,
): ts.CallExpression | undefined {
  if (!declaration.initializer || !isJsFile(declaration.getSourceFile()))
    return undefined;
  let value = unwrap(declaration.initializer);
  while (ts.isPropertyAccessExpression(value)) value = value.expression;
  return isRequireCall(value) ? value : undefined;
}
const requireAlias = (declaration: ts.VariableDeclaration) => {
  const call = requireInitializer(declaration);
  return !!call && isCommonJsRequire(call);
};
/** CommonJS export target text for `exports.x`, `module.exports.x` or `module.exports`. */
export function commonJsTarget(expression: ts.Expression): string | undefined {
  const isModuleExports = (node: ts.Expression) =>
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "module" &&
    node.name.text === "exports";
  if (isModuleExports(expression)) return "module.exports";
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.name) &&
    ((ts.isIdentifier(expression.expression) &&
      expression.expression.text === "exports") ||
      isModuleExports(expression.expression))
  )
    return expression.name.text;
  return undefined;
}
export function commonJsAssignment(node: ts.Node): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isExpressionStatement(node.parent) &&
    ts.isSourceFile(node.parent.parent) &&
    isJsFile(node.getSourceFile()) &&
    commonJsTarget(node.left) !== undefined &&
    // `module.exports = name` is an alias of `name`, not a new declaration.
    !(
      commonJsTarget(node.left) === "module.exports" &&
      isEntityName(unwrap(node.right))
    )
  );
}
/**
 * The variable declaration a destructured name belongs to, climbing only
 * through binding patterns; undefined for a destructured PARAMETER (or any
 * other holder), so a caller never walks past the pattern.
 */
export function rootDeclaration(
  node: ts.BindingElement,
): ts.VariableDeclaration | undefined {
  let current: ts.Node = node;
  while (
    ts.isBindingElement(current) ||
    ts.isObjectBindingPattern(current) ||
    ts.isArrayBindingPattern(current)
  )
    current = current.parent;
  return ts.isVariableDeclaration(current) ? current : undefined;
}
export function eligibleVariable(declaration: ts.VariableDeclaration): boolean {
  const list = declaration.parent;
  return (
    ts.isVariableDeclarationList(list) &&
    ts.isVariableStatement(list.parent) &&
    isStatementContainer(list.parent.parent) &&
    !requireAlias(declaration)
  );
}
export function localFunctionInitializer(
  node: ts.VariableDeclaration,
): boolean {
  return (
    ts.isVariableDeclarationList(node.parent) &&
    !!(node.parent.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) &&
    isFunctionLike(node.initializer)
  );
}

export const isScopedDeclaration = (node: ts.Node) =>
  isLocalCallable(node) ||
  (ts.isEnumDeclaration(node) && !isStatementContainer(node.parent));

/** These declarations were previously absent from the graph. */
export function isLocalCallable(node: ts.Node): boolean {
  return (
    ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      !isStatementContainer(node.parent)) ||
    (ts.isVariableDeclaration(node) &&
      !eligibleVariable(node) &&
      localFunctionInitializer(node))
  );
}
export function outerExpression(expression: ts.Node): ts.Node {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent) ||
    ts.isNonNullExpression(current.parent) ||
    ts.isTypeAssertionExpression(current.parent)
  )
    current = current.parent;
  return current;
}

/** A function literal used as the callee of its own call. */
export function directlyInvoked(
  node: ts.ArrowFunction | ts.FunctionExpression,
): boolean {
  const expression = outerExpression(node);
  return (
    ts.isCallExpression(expression.parent) &&
    expression.parent.expression === expression
  );
}

/** A synchronous function literal bound to a constant. */
export function constantFunction(declaration: ts.Node) {
  if (
    !ts.isVariableDeclaration(declaration) ||
    !(declaration.parent.flags & ts.NodeFlags.Const) ||
    !declaration.initializer
  )
    return undefined;
  const factory = unwrap(declaration.initializer);
  if (
    (!ts.isArrowFunction(factory) && !ts.isFunctionExpression(factory)) ||
    (ts.isFunctionExpression(factory) && factory.asteriskToken) ||
    factory.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
    )
  )
    return undefined;
  return factory;
}

/** An immutable factory with one written function literal as its result. */
export function returnedFunction(declaration: ts.Node) {
  const factory = constantFunction(declaration);
  if (!factory) return undefined;
  let expression: ts.Expression | undefined;
  if (ts.isBlock(factory.body)) {
    const statements = factory.body.statements;
    const last = statements.at(-1);
    if (!last || !ts.isReturnStatement(last)) return undefined;
    // Local declarations can throw, but cannot return a different function.
    for (const statement of statements) {
      if (statement === last) break;
      if (!ts.isVariableStatement(statement)) return undefined;
    }
    expression = last.expression;
  } else expression = factory.body;
  if (!expression) return undefined;
  const result = unwrap(expression);
  return ts.isArrowFunction(result) || ts.isFunctionExpression(result)
    ? result
    : undefined;
}

type Member =
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.MethodSignature
  | ts.ConstructorDeclaration;
export const isOverloadable = (node: ts.Node): node is Member =>
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isMethodSignature(node) ||
  ts.isConstructorDeclaration(node);
export const isStatic = (node: ts.Node) =>
  ts.canHaveModifiers(node) &&
  !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
function siblings(node: ts.Node): readonly ts.Node[] {
  const parent = node.parent;
  if (ts.isSourceFile(parent) || ts.isModuleBlock(parent) || ts.isBlock(parent))
    return parent.statements;
  if (
    ts.isClassLike(parent) ||
    ts.isInterfaceDeclaration(parent) ||
    ts.isTypeLiteralNode(parent) ||
    ts.isObjectLiteralExpression(parent)
  )
    return ts.isObjectLiteralExpression(parent)
      ? parent.properties
      : parent.members;
  return [node];
}
const sameGroup = (a: ts.Node, b: ts.Node) =>
  a.kind === b.kind &&
  isOverloadable(a) &&
  isOverloadable(b) &&
  isStatic(a) === isStatic(b) &&
  (ts.isConstructorDeclaration(a) ||
    (!!a.name && !!b.name && a.name.getText() === b.name.getText()));
const bodiless = (node: ts.Node) =>
  ts.isMethodSignature(node) ||
  (isOverloadable(node) && !(node as { body?: ts.Node }).body);
/** First declaration of an overload set: preceding bodiless signatures with the same name. */
export function overloadGroup(node: Member): { head: Member; tail: Member } {
  const list = siblings(node);
  let index = list.indexOf(node);
  while (
    index > 0 &&
    sameGroup(list[index - 1]!, node) &&
    bodiless(list[index - 1]!)
  )
    index--;
  const head = list[index] as Member;
  let end = index;
  while (
    end + 1 < list.length &&
    bodiless(list[end]!) &&
    sameGroup(list[end + 1]!, node)
  )
    end++;
  return { head, tail: list[end] as Member };
}

/** The module specifier an import binding comes from, if the symbol is one. */
export function bindingSpecifier(
  symbol: ts.Symbol,
  step?: () => void,
): ts.Expression | undefined {
  for (const declaration of symbol.declarations ?? []) {
    const owner = ts.findAncestor(declaration, (node) => {
      step?.();
      return (
        ts.isImportDeclaration(node) ||
        ts.isExportDeclaration(node) ||
        ts.isImportEqualsDeclaration(node) ||
        ts.isVariableDeclaration(node)
      );
    });
    if (!owner) continue;
    if (ts.isImportDeclaration(owner)) return owner.moduleSpecifier;
    if (ts.isExportDeclaration(owner) && owner.moduleSpecifier)
      return owner.moduleSpecifier;
    if (
      ts.isImportEqualsDeclaration(owner) &&
      ts.isExternalModuleReference(owner.moduleReference)
    )
      return owner.moduleReference.expression;
    if (ts.isVariableDeclaration(owner)) {
      const call = requireInitializer(owner);
      if (call) return call.arguments[0];
    }
  }
  return undefined;
}
