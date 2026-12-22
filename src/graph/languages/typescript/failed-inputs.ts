// SPDX-License-Identifier: MIT
// What decides the type of a piece of syntax: one step from a node to the
// nodes its type is read from, through names to their declarations. A class,
// interface or enum is itself, whatever its body mentions.
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import {
  argumentParameters,
  parameterForArgument,
} from "./parameter-syntax.js";
import { signaturesCalled } from "./overloads.js";

/** The type written on a declaration, in JavaScript also by JSDoc. */
export function writtenType(node: ts.Node): ts.TypeNode | undefined {
  const { type } = node as { type?: ts.TypeNode };
  if (type && ts.isTypeNode(type)) return type;
  if (!(node.flags & ts.NodeFlags.JavaScriptFile)) return undefined;
  return ts.isFunctionLike(node)
    ? ts.getJSDocReturnType(node)
    : ts.getJSDocType(node);
}

/** What a function without a written type returns, nested functions aside. */
function returnedExpressions(fn: ts.SignatureDeclaration): ts.Node[] {
  const { body } = fn as { body?: ts.Node };
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression)
      found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** The declarations a name stands for, its aliases followed. */
function declarationsNamed(checker: ts.TypeChecker, node: ts.Node) {
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  return symbol?.declarations ?? [];
}

/** An unannotated parameter: from the type its function is expected to have. */
function expectedParameter(
  checker: ts.TypeChecker,
  parameter: ts.ParameterDeclaration,
  all: boolean,
): ts.Node[] {
  const fn = parameter.parent;
  if (
    !ts.isArrowFunction(fn) &&
    !ts.isFunctionExpression(fn) &&
    !(
      ts.isMethodDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent)
    )
  )
    return [];
  const index = argumentParameters(fn).indexOf(parameter);
  const found: ts.Node[] = [];
  let holder: ts.Node = fn;
  while (ts.isParenthesizedExpression(holder.parent)) holder = holder.parent;
  // The call decides it: its overload, its callee and its other arguments.
  const call = holder.parent;
  if (
    (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
    call.expression !== holder
  )
    found.push(
      ...(all
        ? [call.expression, ...call.arguments!.filter((at) => at !== holder)]
        : [call]),
    );
  const expected = ts.isMethodDeclaration(fn)
    ? checker
        .getContextualType(fn.parent as ts.ObjectLiteralExpression)
        ?.getProperty(fn.name.getText())
    : undefined;
  const type = ts.isMethodDeclaration(fn)
    ? expected && checker.getTypeOfSymbol(expected)
    : checker.getContextualType(fn);
  for (const part of type?.isUnion() ? type.types : type ? [type] : [])
    for (const { declaration } of part.getCallSignatures()) {
      const slot =
        declaration &&
        !ts.isJSDocSignature(declaration) &&
        parameterForArgument(declaration, index)?.type;
      if (slot) found.push(slot);
    }
  return found;
}

/** A destructured name: from its property, and what is taken apart. */
function destructured(
  checker: ts.TypeChecker,
  element: ts.BindingElement,
): ts.Node[] {
  const found: ts.Node[] = element.initializer ? [element.initializer] : [];
  const pattern = element.parent;
  const key = element.propertyName ?? element.name;
  if (ts.isObjectBindingPattern(pattern) && ts.isIdentifier(key))
    found.push(
      ...(checker
        .getPropertyOfType(checker.getTypeAtLocation(pattern), key.text)
        ?.declarations?.filter((declaration) => declaration !== element) ?? []),
    );
  found.push(pattern.parent);
  return found;
}

/**
 * The nodes the type of `node` is read from. With `all`, also the type
 * arguments of classes and interfaces, which give their members' types but
 * do not say which members they have.
 */
export function inputsOf(
  checker: ts.TypeChecker,
  node: ts.Node,
  all: boolean,
): readonly ts.Node[] {
  // A whole module: its members are read from their own declarations.
  if (ts.isSourceFile(node)) return [];
  // `exports.x = value`, `this.x = value`: the declaration is the left side.
  if (
    ts.isBinaryExpression(node.parent) &&
    node.parent.left === node &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return [node.parent.right];
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
    return declarationsNamed(checker, node);
  if (ts.isPropertyAccessExpression(node)) return [node.name, node.expression];
  if (ts.isQualifiedName(node)) return [node.right, node.left];
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
    return [ts.isConstTypeReference(node.type) ? node.expression : node.type];
  if (ts.isSatisfiesExpression(node)) return [node.expression];
  if (ts.isCallExpression(node) && isDynamicImportCallee(node.expression))
    return [];
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    const signatures = signaturesCalled(checker, node).flat();
    // Only a generic or overloaded callee's result depends on its arguments.
    const argued =
      signatures.length > 1 ||
      signatures.some(({ typeParameters }) => typeParameters?.length);
    return [
      node.expression,
      ...(node.typeArguments ?? []),
      ...(argued ? (node.arguments ?? []) : []),
    ];
  }
  if (ts.isTypeReferenceNode(node)) {
    const own =
      all ||
      declarationsNamed(checker, node.typeName).some(ts.isTypeAliasDeclaration);
    return [node.typeName, ...(own ? (node.typeArguments ?? []) : [])];
  }
  if (ts.isFunctionLike(node)) {
    const written = writtenType(node);
    return [
      ...(written ? [written] : returnedExpressions(node)),
      ...(ts.isFunctionTypeNode(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node)
        ? node.parameters.flatMap(({ type }) => type ?? [])
        : []),
    ];
  }
  if (ts.isBindingElement(node)) return destructured(checker, node);
  if (ts.isShorthandPropertyAssignment(node))
    return checker.getShorthandAssignmentValueSymbol(node)?.declarations ?? [];
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (ts.isBinaryExpression(node))
    return node.operatorToken.kind === ts.SyntaxKind.CommaToken ||
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? [node.right]
      : [node.left, node.right];
  const written = writtenType(node);
  if (written) return [written];
  const { initializer } = node as { initializer?: ts.Expression };
  if (initializer && !ts.isStatement(node)) return [initializer];
  if (ts.isParameter(node)) return expectedParameter(checker, node, all);
  if (ts.isVariableDeclaration(node)) {
    const loop = node.parent.parent;
    return ts.isForOfStatement(loop) || ts.isForInStatement(loop)
      ? [loop.expression]
      : [];
  }
  if (ts.isExportAssignment(node)) return [node.expression];
  // Members are read from their own declarations; a body gives no type.
  if (
    ts.isStatement(node) ||
    ts.isClassLike(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isObjectLiteralExpression(node)
  )
    return [];
  const parts: ts.Node[] = [];
  ts.forEachChild(node, (child) => void parts.push(child));
  return parts;
}
