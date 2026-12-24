// SPDX-License-Identifier: MIT
// Calls whose overload the compiler chose by an order nobody wrote. An
// intersection inferred from a union (`Merge<A | B>`) lists its members, and
// so their overloads, in the order the compiler first met the union's types:
// another file asked about earlier can change which of them answers. A member
// taken from such a call's result is a definite target only if it is the same
// one in every type the result can have.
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
  const calledAs = (call: Call) =>
    ts.isNewExpression(call)
      ? ts.SignatureKind.Construct
      : ts.SignatureKind.Call;
  const mergedIn = (call: Call) =>
    mergedSignatures(
      checker.getTypeAtLocation(call.expression),
      calledAs(call),
    );
  /**
   * Whether overloads of several merged members accept a call, and give
   * different results, or a `callback` its parameters.
   */
  function undecided(call: Call, callback: boolean): boolean {
    const merged = mergedIn(call);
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
  const unordered = (value: ts.Node) => search(value, answers, chosen);

  /** What is written for an alias's type parameters, where it is used. */
  type Given = Map<ts.Declaration, { type: ts.TypeNode; given: Given }>;
  /** Whether a written type mentions a type parameter with nothing given. */
  const isOpen = (node: ts.Node, given: Given): boolean => {
    if (ts.isTypeReferenceNode(node)) {
      const parameter = declaredBy(node).find(ts.isTypeParameterDeclaration);
      const put = parameter && given.get(parameter);
      if (parameter) return !put || isOpen(put.type, put.given);
    }
    return !!ts.forEachChild(node, (part) => isOpen(part, given) || undefined);
  };
  /**
   * Whether a written type has members of the same declarations whatever its
   * open type parameters are: it is a class, an interface or a literal, or is
   * put together of such types. A condition has to be decided by what is
   * written.
   */
  function sameMembers(
    type: ts.TypeNode | undefined,
    given: Given = new Map(),
    depth = 0,
  ): boolean {
    if (!type || depth > 50) return false;
    const within = (part: ts.TypeNode, put = given) =>
      sameMembers(part, put, depth + 1);
    if (ts.isParenthesizedTypeNode(type)) return within(type.type);
    if (ts.isIntersectionTypeNode(type))
      return type.types.every((part) => within(part));
    if (ts.isConditionalTypeNode(type))
      return (
        !isOpen(type.checkType, given) &&
        !isOpen(type.extendsType, given) &&
        within(type.trueType) &&
        within(type.falseType)
      );
    if (ts.isTypeLiteralNode(type)) return true;
    if (!ts.isTypeReferenceNode(type)) return false;
    return declaredBy(type).some((declaration) => {
      if (ts.isTypeParameterDeclaration(declaration)) {
        const put = given.get(declaration);
        return !!put && within(put.type, put.given);
      }
      if (!ts.isTypeAliasDeclaration(declaration))
        return (
          ts.isInterfaceDeclaration(declaration) ||
          ts.isClassDeclaration(declaration)
        );
      const put: Given = new Map();
      declaration.typeParameters?.forEach((parameter, index) => {
        const written = type.typeArguments?.[index];
        if (written) put.set(parameter, { type: written, given });
        else if (parameter.default)
          put.set(parameter, { type: parameter.default, given: put });
      });
      return within(declaration.type, put);
    });
  }
  /** Whether an argument of any type is taken for a parameter. */
  const takesAny = (parameter: ts.ParameterDeclaration | undefined) => {
    if (!parameter?.type) return false;
    const type = checker.getTypeAtLocation(parameter.type);
    return (
      !!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) ||
      (!!(type.flags & ts.TypeFlags.TypeParameter) && !type.getConstraint())
    );
  };
  /** Whether a call has the same signature whatever its arguments' types are
   * that rest on an order: it is the first one, and takes them all. */
  function sameSignature(call: Call): boolean {
    const chosen = checker.getResolvedSignature(call)?.declaration;
    const [first] = checker.getSignaturesOfType(
      checker.getTypeAtLocation(call.expression),
      calledAs(call),
    );
    if (!chosen || chosen !== first?.declaration) return false;
    const parameters = chosen.parameters as readonly ts.ParameterDeclaration[];
    return !!call.arguments?.every(
      (argument, index) => !unordered(argument) || takesAny(parameters[index]),
    );
  }
  /**
   * The types a value can have, whichever order the compiler meets types in,
   * each true up to its type arguments; undefined where they are not known.
   */
  function typesOf(value: ts.Expression, depth = 0): ts.Type[] | undefined {
    const now = () => [checker.getTypeAtLocation(value)];
    if (!unordered(value)) return now();
    if (depth > 50) return undefined;
    if (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value))
      return typesOf(value.expression, depth + 1);
    if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
      if (!typesOf(value.expression, depth + 1)) return undefined;
      const merged = mergedIn(value).flat();
      if (merged.length)
        return merged.map((one) => checker.getReturnTypeOfSignature(one));
      const { declaration } = checker.getResolvedSignature(value) ?? {};
      return declaration &&
        sameMembers(writtenType(declaration)) &&
        sameSignature(value)
        ? now()
        : undefined;
    }
    // A member of one type, whose own type does not follow from arguments.
    if (!ts.isPropertyAccessExpression(value)) return undefined;
    const members = membersInAnyOrder(
      value.expression,
      value.name.text,
      depth + 1,
    );
    return members?.length === 1 &&
      members[0]!.declarations!.every((member) => sameMembers(writtenType(member)))
      ? now()
      : undefined;
  }
  /**
   * The members of a name in all types that such a value can have, each
   * declaration once; undefined where they are not known.
   */
  function membersInAnyOrder(
    value: ts.Expression,
    name: string,
    depth = 0,
  ): readonly ts.Symbol[] | undefined {
    const found = new Map<ts.Declaration, ts.Symbol>();
    for (const type of typesOf(value, depth) ?? []) {
      const member = checker.getPropertyOfType(
        checker.getApparentType(checker.getNonNullableType(type)),
        name,
      );
      const [first] = member?.declarations ?? [];
      if (!first) return undefined;
      found.set(first, member!);
    }
    return found.size ? [...found.values()] : undefined;
  }
  return { unordered, membersInAnyOrder };
}
