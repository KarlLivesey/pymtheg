// SPDX-License-Identifier: MIT
import ts from "typescript";
import { staticName } from "./object-producers.js";

/** The mapped type that made a member (the compiler's own note of it). */
const mappingOf = (symbol: ts.Symbol): ts.MappedTypeNode | undefined =>
  (
    symbol as {
      links?: { mappedType?: { declaration?: ts.MappedTypeNode } };
    }
  ).links?.mappedType?.declaration;

/**
 * Whether a condition on the way to what a type is tests a type inferred from
 * a part of another. Of merged overloads the compiler infers from one, by an
 * order nobody wrote: another order can take the other branch. A type that is
 * only given a name (`T extends infer V`) is what it was.
 */
function testsInferred(checker: ts.TypeChecker, start: ts.TypeNode): boolean {
  let steps = 0;
  const declared = (node: ts.TypeReferenceNode) => {
    let symbol = checker.getSymbolAtLocation(node.typeName);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations ?? [];
  };
  type Parameters = ReadonlySet<ts.Declaration>;
  /** Whether a type names one so inferred: itself, by a parameter given one,
   * or by an alias that infers. Far too long a way counts as yes. */
  const inferred = (node: ts.Node, given: Parameters): boolean => {
    if (++steps > 2000) return true;
    if (ts.isInferTypeNode(node))
      return ts.isConditionalTypeNode(node.parent)
        ? inferred(node.parent.checkType, given)
        : true;
    return (
      (ts.isTypeReferenceNode(node) &&
        declared(node).some((one) =>
          ts.isTypeParameterDeclaration(one)
            ? given.has(one) ||
              (ts.isInferTypeNode(one.parent) && inferred(one.parent, given))
            : ts.isTypeAliasDeclaration(one) && inferred(one.type, given),
        )) ||
      !!ts.forEachChild(node, (part) => inferred(part, given) || undefined)
    );
  };
  const look = (node: ts.TypeNode, given: Parameters): boolean => {
    if (++steps > 2000) return true;
    if (ts.isConditionalTypeNode(node))
      return (
        inferred(node.checkType, given) ||
        look(node.trueType, given) ||
        look(node.falseType, given)
      );
    if (ts.isParenthesizedTypeNode(node)) return look(node.type, given);
    if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node))
      return node.types.some((part) => look(part, given));
    const alias =
      ts.isTypeReferenceNode(node) &&
      declared(node).find(ts.isTypeAliasDeclaration);
    if (!alias) return false;
    const own = alias.typeParameters?.filter((_, index) => {
      const argument = node.typeArguments?.[index];
      return argument && inferred(argument, given);
    });
    return look(alias.type, new Set(own));
  };
  return look(start, new Set());
}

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
  const mapping = symbol && mappingOf(symbol);
  if (mapping)
    return (
      checker.getNonNullableType(checker.getTypeOfSymbol(symbol!)) === at &&
      !!mapping.type &&
      !testsInferred(checker, mapping.type)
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
