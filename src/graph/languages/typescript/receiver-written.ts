// SPDX-License-Identifier: MIT
import ts from "typescript";
import { mappedTemplate, testsInferred } from "./mapped-template.js";
import { staticName } from "./object-producers.js";

/**
 * Whether the checker's type for a receiver is written at the receiver
 * itself: an `as T` assertion, or the written type of the declaration that
 * types it (a variable, parameter, property or property signature, the
 * property a destructured name takes, a call's declared return type, or the
 * class an unannotated declaration's `new C(…)` initializer names, or the
 * template of the mapped type that makes the property), with
 * no inference between that type and the receiver. A written type is never
 * a union the checker reduced from several producers (C-41), so a call
 * through it goes through the member that type declares.
 */
export function writtenReceiver(
  checker: ts.TypeChecker,
  receiver: ts.Expression,
): boolean {
  let node = receiver;
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node))
    node = node.expression;
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
    return !ts.isConstTypeReference(node.type);
  const at = checker.getNonNullableType(checker.getTypeAtLocation(node));
  const same = (type: ts.TypeNode | undefined) =>
    !!type &&
    checker.getNonNullableType(checker.getTypeFromTypeNode(type)) === at;
  if (ts.isCallExpression(node)) {
    const declaration = checker.getResolvedSignature(node)?.declaration;
    return (
      !!declaration &&
      !ts.isJSDocSignature(declaration) &&
      same(declaration.type)
    );
  }
  let symbol = ts.isIdentifier(node)
    ? checker.getSymbolAtLocation(node)
    : ts.isPropertyAccessExpression(node)
      ? checker.getSymbolAtLocation(node.name)
      : undefined;
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  // A member that a mapped type makes: its type is the written template's, as
  // the compiler reads it for one key.
  const template = symbol && mappedTemplate(symbol);
  if (template)
    return (
      checker.getNonNullableType(checker.getTypeOfSymbol(symbol!)) === at &&
      !testsInferred(checker, template)
    );
  let declaration = symbol?.valueDeclaration;
  if (declaration && ts.isBindingElement(declaration)) {
    // The property a destructured name takes, with no default beside it.
    const name =
      !declaration.initializer && !declaration.dotDotDotToken
        ? staticName(declaration.propertyName ?? declaration.name)
        : undefined;
    declaration =
      name === undefined
        ? undefined
        : checker.getPropertyOfType(
            checker.getTypeAtLocation(declaration.parent),
            name,
          )?.valueDeclaration;
  }
  if (
    !declaration ||
    !(
      ts.isVariableDeclaration(declaration) ||
      ts.isParameter(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertySignature(declaration)
    )
  )
    return false;
  if (declaration.type) return same(declaration.type);
  // No annotation: `new C(…)` writes the type as `: C` would, the instance
  // type of the class it names (with any type arguments).
  let value = (declaration as { initializer?: ts.Expression }).initializer;
  while (value && ts.isParenthesizedExpression(value)) value = value.expression;
  if (!value || !ts.isNewExpression(value)) return false;
  let named = checker.getSymbolAtLocation(value.expression);
  if (named && named.flags & ts.SymbolFlags.Alias)
    named = checker.getAliasedSymbol(named);
  if (!named || !(named.flags & ts.SymbolFlags.Class)) return false;
  const instance = checker.getDeclaredTypeOfSymbol(named);
  return (
    at === instance ||
    (!!((at as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) &&
      (at as ts.TypeReference).target === instance)
  );
}
