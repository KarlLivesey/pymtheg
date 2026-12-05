// SPDX-License-Identifier: MIT
import ts from "typescript";

/** Strips parentheses and type-only wrappers around a value. */
export function unwrap(value: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isSatisfiesExpression(value)
  )
    value = value.expression;
  return value;
}

/** Binding targets of an assignment pattern. */
export function targets(
  value: ts.Expression,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  emit: (symbol: ts.Symbol | undefined, target: ts.Expression) => void,
) {
  value = unwrap(value);
  if (ts.isArrayLiteralExpression(value)) {
    for (const element of value.elements)
      if (!ts.isOmittedExpression(element))
        targets(
          ts.isSpreadElement(element) ? element.expression : element,
          symbolAt,
          emit,
        );
  } else if (ts.isObjectLiteralExpression(value)) {
    for (const property of value.properties) {
      if (ts.isPropertyAssignment(property))
        targets(property.initializer, symbolAt, emit);
      else if (ts.isShorthandPropertyAssignment(property)) {
        const symbol = symbolAt(property.name);
        emit(symbol, property.name);
      } else if (ts.isSpreadAssignment(property))
        targets(property.expression, symbolAt, emit);
    }
  } else if (
    ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    targets(value.left, symbolAt, emit);
  else {
    const symbol = symbolAt(value);
    emit(symbol, value);
  }
}

/** A CommonJS `exports` or `module.exports` member target. */
export function exportTarget(value: ts.Expression) {
  const parts: string[] = [];
  value = unwrap(value);
  while (
    ts.isPropertyAccessExpression(value) ||
    ts.isElementAccessExpression(value)
  ) {
    if (ts.isPropertyAccessExpression(value)) parts.unshift(value.name.text);
    else if (ts.isStringLiteral(value.argumentExpression))
      parts.unshift(value.argumentExpression.text);
    else return false;
    value = unwrap(value.expression);
  }
  return (
    ts.isIdentifier(value) &&
    (value.text === "exports" ||
      (value.text === "module" && parts[0] === "exports"))
  );
}

export interface SafeUseRules {
  scalar: (node: ts.Node) => boolean;
  capturedCallable: (node: ts.Expression) => boolean;
  forwardedNamespace: (node: ts.Node) => boolean;
}
/** Whether this expression use cannot let its value escape. */
export function safeUse(value: ts.Expression, rules: SafeUseRules): boolean {
  const p = value.parent;
  if (!p) return false;
  if (ts.isExpressionStatement(p)) return true; // discarded value; children are classified separately
  if (ts.isShorthandPropertyAssignment(p) && p.name === value) return false;
  for (
    let node: ts.Node | undefined = p;
    node && !ts.isSourceFile(node);
    node = node.parent
  ) {
    if (
      ts.isTypeNode(node) ||
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node)
    )
      return true;
    if (ts.isStatement(node) || ts.isExpression(node)) break;
  }
  if (
    ("name" in p && p.name === value && !ts.isComputedPropertyName(p)) ||
    (ts.isBindingElement(p) && p.propertyName === value)
  )
    return true;
  if (ts.isVariableDeclaration(p) && p.initializer === value) return true; // tracked local alias
  if (
    ts.isBinaryExpression(p) &&
    p.right === value &&
    p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    exportTarget(p.left) &&
    rules.forwardedNamespace(value)
  )
    return true;
  if (
    ts.isBinaryExpression(p) &&
    p.left === value &&
    p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    p.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return true;
  if (
    ts.isBinaryExpression(p) &&
    p.right === value &&
    p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(p.left)
  )
    return true;
  if (
    (ts.isCallExpression(p) || ts.isNewExpression(p)) &&
    p.expression === value
  )
    return true; // callable identity, not object escape
  if (
    (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) &&
    p.expression === value
  ) {
    if (rules.scalar(p)) return true;
    const call = p.parent;
    if (
      (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
      call.expression === p
    )
      return rules.capturedCallable(p);
    return safeUse(p, rules);
  }
  if (
    ts.isParenthesizedExpression(p) ||
    ts.isAsExpression(p) ||
    ts.isTypeAssertionExpression(p) ||
    ts.isNonNullExpression(p) ||
    ts.isSatisfiesExpression(p)
  )
    return safeUse(p, rules);
  if (ts.isIfStatement(p) && p.expression === value) return true;
  if (ts.isTypeOfExpression(p) || ts.isVoidExpression(p)) return true;
  if (
    ts.isPrefixUnaryExpression(p) &&
    p.operator === ts.SyntaxKind.ExclamationToken
  )
    return true;
  if (
    ts.isBinaryExpression(p) &&
    [
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ].includes(p.operatorToken.kind)
  )
    return true;
  return false;
}

/** A function body directly bound to this callee, if any. */
export function callable(
  expression: ts.Expression,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  seen = new Set<ts.Symbol>(),
): ts.SignatureDeclaration | undefined {
  expression = unwrap(expression);
  if (ts.isFunctionExpression(expression) || ts.isArrowFunction(expression))
    return expression;
  const symbol = symbolAt(expression);
  if (!symbol || seen.has(symbol)) return undefined;
  seen.add(symbol);
  for (const declaration of symbol.declarations ?? []) {
    if (
      (ts.isFunctionDeclaration(declaration) ||
        ts.isMethodDeclaration(declaration)) &&
      declaration.body
    )
      return declaration;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      const fn = callable(declaration.initializer, symbolAt, seen);
      if (fn) return fn;
    }
  }
  return undefined;
}

/** An `Object`/`Reflect` call that writes its first argument. */
export function reflective(
  expression: ts.Expression,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  seen = new Set<ts.Symbol>(),
): boolean {
  expression = unwrap(expression);
  if (ts.isIdentifier(expression)) {
    const symbol = symbolAt(expression);
    if (!symbol || seen.has(symbol)) return false;
    seen.add(symbol);
    return (
      symbol.declarations?.some(
        (d) =>
          ts.isVariableDeclaration(d) &&
          !!d.initializer &&
          reflective(d.initializer, symbolAt, seen),
      ) ?? false
    );
  }
  if (
    !ts.isPropertyAccessExpression(expression) &&
    !ts.isElementAccessExpression(expression)
  )
    return false;
  const root = unwrap(expression.expression),
    key = ts.isPropertyAccessExpression(expression)
      ? expression.name.text
      : ts.isStringLiteral(expression.argumentExpression)
        ? expression.argumentExpression.text
        : "";
  return (
    ts.isIdentifier(root) &&
    ["Object", "Reflect"].includes(root.text) &&
    [
      "assign",
      "defineProperty",
      "defineProperties",
      "setPrototypeOf",
      "set",
      "deleteProperty",
    ].includes(key)
  );
}
