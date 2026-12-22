// SPDX-License-Identifier: MIT
// Calls whose overload the compiler chose by an order nobody wrote. An
// intersection inferred from a union (`Merge<A | B>`) lists its members, and
// so their overloads, in the order the compiler first met the union's types:
// another file asked about earlier can change which of them answers. A member
// taken from such a call's result is not a definite target.
import ts from "typescript";
import {
  callTaking,
  inputsOf,
  searchInputs,
  writtenType,
} from "./failed-inputs.js";
import { acceptingOverloads } from "./overloads.js";

type Call = ts.CallExpression | ts.NewExpression;
type Answers = Map<ts.Node, true | null>;

export function mergedOverloads(checker: ts.TypeChecker) {
  const answers: Answers = new Map();
  const search = (
    start: ts.Node,
    known: Answers,
    test: (node: ts.Node) => true | undefined,
  ): boolean =>
    !!searchInputs(
      start,
      known,
      test,
      (node) => inputsOf(checker, node, false),
      () => true,
    );
  /** The declarations a written type names, its import followed. */
  function declaredBy(type: ts.TypeReferenceNode) {
    let symbol = checker.getSymbolAtLocation(type.typeName);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations ?? [];
  }

  /** Whether a written type says the order of every member it merges. */
  function ordered(type: ts.TypeNode | undefined, depth = 0): boolean {
    // An alias of itself, which the compiler reports, has no order.
    if (!type || depth > 50) return false;
    if (ts.isParenthesizedTypeNode(type)) return ordered(type.type, depth);
    if (ts.isIntersectionTypeNode(type))
      return type.types.every((member) => ordered(member, depth));
    if (ts.isTypeLiteralNode(type) || ts.isFunctionTypeNode(type)) return true;
    return (
      ts.isTypeReferenceNode(type) &&
      declaredBy(type).some(
        (declaration) =>
          ts.isInterfaceDeclaration(declaration) ||
          ts.isClassDeclaration(declaration) ||
          (ts.isTypeAliasDeclaration(declaration) &&
            ordered(declaration.type, depth + 1)),
      )
    );
  }
  /** Whether the value called, or whose member is, has such a type written. */
  function writtenOrder(callee: ts.Expression): boolean {
    const value = ts.isPropertyAccessExpression(callee)
      ? callee.expression
      : callee;
    const symbol = checker.getSymbolAtLocation(value);
    const target =
      symbol && symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const declaration = target?.valueDeclaration;
    return !!declaration && ordered(writtenType(declaration));
  }
  /**
   * For each intersection with several callable members, the overloads of all
   * of them: the compiler's own list leaves out one identical to another's.
   */
  function mergedSignatures(type: ts.Type, kind: ts.SignatureKind) {
    const plain = checker.getNonNullableType(type);
    return (plain.isUnion() ? plain.types : [plain]).flatMap((part) => {
      const callable = part.isIntersection()
        ? part.types
            .map((member) => checker.getSignaturesOfType(member, kind))
            .filter((signatures) => signatures.length)
        : [];
      return callable.length > 1 ? [callable.flat()] : [];
    });
  }
  const severalResults = (signatures: readonly ts.Signature[]) =>
    new Set(
      signatures.map((signature) =>
        checker.getReturnTypeOfSignature(signature),
      ),
    ).size > 1;
  /**
   * Whether overloads of several merged members accept a call, and give
   * different results, or a `callback` its parameters.
   */
  function undecided(call: Call, callback: boolean): boolean {
    const merged = mergedSignatures(
      checker.getTypeAtLocation(call.expression),
      ts.isNewExpression(call)
        ? ts.SignatureKind.Construct
        : ts.SignatureKind.Call,
    );
    return (
      merged.some((signatures) => {
        const left = acceptingOverloads(
          checker,
          signatures,
          call,
          // Typed by the overload chosen: it says nothing about the others.
          (value) =>
            (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) &&
            value.parameters.some((parameter) => !writtenType(parameter)),
        );
        return left.length > 1 && (callback || severalResults(left));
      }) && !writtenOrder(call.expression)
    );
  }

  // ----- a type computed from one overload (`ReturnType<…>`) -----
  const merges: Answers = new Map();
  /** `infer` in a pattern; with `taken`, as what a function takes. */
  const infers = (type: ts.Node, taken: boolean): boolean =>
    (ts.isInferTypeNode(type) && !taken) ||
    !!ts.forEachChild(
      type,
      (child) => infers(child, taken && !ts.isParameter(type)) || undefined,
    );
  /** Whether a written type leads to one that makes an intersection of a union. */
  const mergesUnion = (type: ts.TypeNode) =>
    search(type, merges, (node) =>
      ts.isConditionalTypeNode(node) && infers(node.extendsType, true)
        ? true
        : undefined,
    );
  /** The compiler infers from one overload of a function, the last. */
  function undecidedType(node: ts.Node): boolean {
    if (ts.isConditionalTypeNode(node))
      return infers(node.extendsType, false) && mergesUnion(node.checkType);
    return (
      ts.isTypeReferenceNode(node) &&
      declaredBy(node).some(ts.isTypeAliasDeclaration) &&
      !!node.typeArguments?.some((argument) =>
        mergedSignatures(
          checker.getTypeAtLocation(argument),
          ts.SignatureKind.Call,
        ).some(severalResults),
      )
    );
  }

  const chosen = (node: ts.Node): true | undefined => {
    if (ts.isTypeNode(node)) return undecidedType(node) || undefined;
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      return undecided(node, false) || undefined;
    const call =
      ts.isParameter(node) && !writtenType(node)
        ? callTaking(node.parent)
        : undefined;
    return (call && undecided(call, true)) || undefined;
  };
  /** Whether the type of `value` rests on such a call. */
  return (value: ts.Node): boolean => search(value, answers, chosen);
}
