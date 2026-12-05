// SPDX-License-Identifier: MIT
import ts from "typescript";
import { unanswered } from "./taint-state.js";

/**
 * Whether a node is a type argument (or array element type) that decides
 * only member types, not which members exist: an argument of a class or
 * interface (`Promise<Job>`, `QueueGetters<Job>`). An argument of a type
 * alias (`Pick<BaseI, "m">`, a mapped type) can decide the members.
 */
export function isTypeArgument(
  node: ts.Node,
  checker: ts.TypeChecker,
): boolean {
  const parent = node.parent;
  if (
    ts.isTypeReferenceNode(parent) ||
    ts.isExpressionWithTypeArguments(parent)
  ) {
    const name = ts.isTypeReferenceNode(parent)
      ? parent.typeName
      : parent.expression;
    let referenced: ts.Symbol | undefined;
    try {
      referenced = checker.getSymbolAtLocation(
        ts.isQualifiedName(name) ? name.right : name,
      );
      if (referenced && referenced.flags & ts.SymbolFlags.Alias)
        referenced = checker.getAliasedSymbol(referenced);
    } catch (error) {
      referenced = unanswered(error);
    }
    if (
      !referenced ||
      !(referenced.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))
    )
      return false;
  }
  return (
    ((ts.isTypeReferenceNode(parent) ||
      ts.isExpressionWithTypeArguments(parent) ||
      ts.isCallExpression(parent) ||
      ts.isNewExpression(parent) ||
      ts.isImportTypeNode(parent)) &&
      !!parent.typeArguments?.includes(node as ts.TypeNode)) ||
    (ts.isArrayTypeNode(parent) && parent.elementType === node)
  );
}

/** Only a generic or overloaded callee's result depends on its arguments. */
export function argumentsMatter(
  call: ts.CallExpression | ts.NewExpression,
  checker: ts.TypeChecker,
) {
  try {
    const type = checker.getTypeAtLocation(call.expression);
    // Through the checker, not the type object: a type's own lookup
    // calls the compiler's checker directly, outside the call bound.
    const signatures = checker.getSignaturesOfType(
      type,
      ts.isNewExpression(call)
        ? ts.SignatureKind.Construct
        : ts.SignatureKind.Call,
    );
    return (
      signatures.length > 1 ||
      signatures.some((signature) => !!signature.typeParameters?.length)
    );
  } catch (error) {
    return unanswered(error);
  }
}
