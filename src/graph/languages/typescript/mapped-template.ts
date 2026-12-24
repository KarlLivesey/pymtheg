// SPDX-License-Identifier: MIT
// The written template of a mapped type: what types the members it makes.
import ts from "typescript";

/** The template a member is typed by, if a mapped type made it (the compiler's
 * own note of it). */
export const mappedTemplate = (symbol: ts.Symbol): ts.TypeNode | undefined =>
  (
    symbol as {
      links?: { mappedType?: { declaration?: ts.MappedTypeNode } };
    }
  ).links?.mappedType?.declaration?.type;

/**
 * Whether a condition on the way to what a type is tests a type inferred from
 * a part of another. Of merged overloads the compiler infers from one, by an
 * order nobody wrote: another order can take the other branch. A type that is
 * only given a name (`T extends infer V`) is what it was.
 */
export function testsInferred(
  checker: ts.TypeChecker,
  start: ts.TypeNode,
): boolean {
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
