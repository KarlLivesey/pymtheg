// SPDX-License-Identifier: MIT
// Calls whose overload the compiler chose by an order nobody wrote. An
// intersection inferred from a union (`Merge<A | B>`) lists its members, and
// so their overloads, in the order the compiler first met the union's types:
// another file asked about earlier can change which of them answers. Every
// intersection counts as such unless its order is shown to be written. A member
// taken from such a call's result is a definite target only if it is the same
// one in every type the result can have.
import ts from "typescript";
import {
  callTaking,
  inputsOf,
  searchInputs,
  writtenType,
} from "./failed-inputs.js";
import { statistics } from "./module-claims.js";
import { acceptingOverloads } from "./overloads.js";

type Call = ts.CallExpression | ts.NewExpression;
type Answers = Map<ts.Node, true | null>;

/** For each type parameter in reach, whether its argument always has the same
 * members. */
type Given = ReadonlyMap<ts.Declaration, boolean>;
/** The argument written for each type parameter in reach. */
type Scope = ReadonlyMap<ts.Declaration, Place>;
/** A written type, with what the parameters it names stand for there. */
interface Place {
  readonly type: ts.TypeNode | undefined;
  readonly scope: Scope;
}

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
  function declaredBy(
    type: ts.TypeReferenceNode | ts.ExpressionWithTypeArguments,
  ) {
    let symbol = checker.getSymbolAtLocation(
      ts.isTypeReferenceNode(type) ? type.typeName : type.expression,
    );
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations ?? [];
  }

  const orders = new Map<ts.Declaration, boolean>();
  /** Whether the type a declaration names is ordered, with all it extends.
   * One that leads back to itself, which the compiler reports, is not. */
  function declaredOrder(
    declaration:
      | ts.TypeAliasDeclaration
      | ts.InterfaceDeclaration
      | ts.ClassDeclaration,
  ): boolean {
    const known = orders.get(declaration);
    if (known !== undefined) return known;
    orders.set(declaration, false);
    const found = ts.isTypeAliasDeclaration(declaration)
      ? ordered(declaration.type)
      : (declaration.heritageClauses ?? []).every(
          ({ token, types }) =>
            token !== ts.SyntaxKind.ExtendsKeyword || types.every(ordered),
        );
    orders.set(declaration, found);
    return found;
  }
  /**
   * Whether a written type says the order of all it merges: it is a class, an
   * interface, a literal or a function, or is put together of such types.
   * What a type parameter or a condition stands for is written elsewhere.
   */
  function ordered(type: ts.TypeNode | undefined): boolean {
    if (!type) return false;
    if (ts.isParenthesizedTypeNode(type)) return ordered(type.type);
    if (ts.isIntersectionTypeNode(type) || ts.isUnionTypeNode(type))
      return type.types.every(ordered);
    if (
      ts.isTypeReferenceNode(type) ||
      ts.isExpressionWithTypeArguments(type)
    ) {
      const types = declaredBy(type).filter(
        (declaration) =>
          ts.isInterfaceDeclaration(declaration) ||
          ts.isClassDeclaration(declaration) ||
          ts.isTypeAliasDeclaration(declaration),
      );
      return types.length > 0 && types.every(declaredOrder);
    }
    return (
      ts.isTypeLiteralNode(type) ||
      ts.isFunctionTypeNode(type) ||
      ts.isConstructorTypeNode(type) ||
      ts.isLiteralTypeNode(type) ||
      type.kind === ts.SyntaxKind.UndefinedKeyword
    );
  }
  /**
   * Whether a member stands among those the owner's own declaration writes,
   * or a module exports. A type the compiler made (mapped, spread) has copies
   * of members that others declare, and one that extends has theirs.
   */
  const ownMember = (owner: ts.Type, member: ts.Symbol): boolean => {
    const plain = checker.getApparentType(checker.getNonNullableType(owner));
    if (plain.isUnion())
      return plain.types.every((part) => {
        const own = checker.getPropertyOfType(part, member.name);
        return !!own && ownMember(part, own);
      });
    if (plain.isIntersection()) return false;
    const { members, exports } = plain.symbol ?? {};
    const own =
      members?.get(member.escapedName) ?? exports?.get(member.escapedName);
    return (
      !!own?.declarations &&
      !!member.declarations?.every((one) => own.declarations!.includes(one))
    );
  };
  /** Whether the type a declaration gives is written there, order and all. */
  const declaresOrder = (declaration: ts.Declaration, depth: number) => {
    if (ts.isFunctionLike(declaration) && !ts.isAccessor(declaration))
      return true;
    const type = writtenType(declaration);
    if (type) return ordered(type);
    const { initializer } = declaration as { initializer?: ts.Expression };
    return (
      ts.isVariableDeclaration(declaration) &&
      !!initializer &&
      writtenOrder(initializer, depth + 1)
    );
  };
  /**
   * Whether the order of all that a value's type merges is written where the
   * value comes from. Nothing else is known to say it: a type inferred from a
   * union merges its members in the order the compiler met them.
   */
  function writtenOrder(value: ts.Expression, depth = 0): boolean {
    if (depth > 50) return false;
    const type = checker.getTypeAtLocation(value);
    if (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value))
      return writtenOrder(value.expression, depth + 1);
    if (ts.isAsExpression(value) || ts.isTypeAssertionExpression(value))
      return ordered(value.type);
    if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
      const { declaration } = checker.getResolvedSignature(value) ?? {};
      return !!declaration && ordered(writtenType(declaration));
    }
    const member = ts.isPropertyAccessExpression(value);
    if (!member && !ts.isIdentifier(value)) return false;
    let symbol = checker.getSymbolAtLocation(member ? value.name : value);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    if (!symbol?.declarations?.length) return false;
    // Narrowed to a type its declaration does not name.
    const declared = checker.getNonNullableType(
      checker.getTypeOfSymbol(symbol),
    );
    const now = checker.getNonNullableType(type);
    if (
      now !== declared &&
      !(declared.isUnion() && declared.types.includes(now))
    )
      return false;
    if (!symbol.declarations.every((one) => declaresOrder(one, depth)))
      return false;
    if (!member) return true;
    return (
      ownMember(checker.getTypeAtLocation(value.expression), symbol) ||
      writtenOrder(value.expression, depth + 1)
    );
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
  const infers = (pattern: ts.Node): boolean =>
    ts.isInferTypeNode(pattern) ||
    !!ts.forEachChild(pattern, (part) => infers(part) || undefined);
  /** Whether a type is of several overloads that nobody put in an order. */
  const severalOverloads = (type: ts.TypeNode) =>
    mergedSignatures(
      checker.getTypeAtLocation(type),
      ts.SignatureKind.Call,
    ).some(severalResults);
  /** The compiler infers from one overload of a function, the last. */
  function undecidedType(node: ts.Node): boolean {
    if (ts.isConditionalTypeNode(node))
      return infers(node.extendsType) && severalOverloads(node.checkType);
    return (
      ts.isTypeReferenceNode(node) &&
      declaredBy(node).some(ts.isTypeAliasDeclaration) &&
      !!node.typeArguments?.some(severalOverloads)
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

  /**
   * Whether a written type has members of the same declarations whatever its
   * type arguments are: it is a class, an interface or a literal, or is put
   * together of such types. A parameter of an alias stands for the argument
   * written for it, which is asked where it is written. A parameter of anything else is inferred, and has none.
   * An alias that leads back to itself is not such a type.
   */
  function sameMembers({ type: asked, scope }: Place): boolean {
    // Kept for this one question, by the alias and what is given for its
    // parameters: aliases can name others twice, level upon level. No answer
    // depends on what was asked before.
    const known = new Map<ts.Declaration, Map<string, boolean>>();
    const following = new Set<ts.Declaration>();
    /** How often an alias led back to one being followed. */
    let returns = 0;
    const same = (type: ts.TypeNode | undefined, given: Given): boolean => {
      if (!type) return false;
      if (ts.isParenthesizedTypeNode(type)) return same(type.type, given);
      if (ts.isIntersectionTypeNode(type))
        return type.types.every((part) => same(part, given));
      if (ts.isTypeLiteralNode(type)) return true;
      if (!ts.isTypeReferenceNode(type)) return false;
      return declaredBy(type).some((declaration) => {
        if (ts.isTypeParameterDeclaration(declaration))
          return given.get(declaration) === true;
        if (ts.isTypeAliasDeclaration(declaration))
          return sameAlias(declaration, type.typeArguments, given);
        return (
          ts.isInterfaceDeclaration(declaration) ||
          ts.isClassDeclaration(declaration)
        );
      });
    };
    function sameAlias(
      alias: ts.TypeAliasDeclaration,
      written: readonly ts.TypeNode[] | undefined,
      given: Given,
    ): boolean {
      if (following.has(alias)) {
        returns++;
        return false;
      }
      const own = new Map<ts.Declaration, boolean>();
      alias.typeParameters?.forEach((parameter, index) => {
        const argument = written?.[index];
        own.set(
          parameter,
          argument ? same(argument, given) : same(parameter.default, own),
        );
      });
      const answers = known.get(alias) ?? new Map<string, boolean>();
      known.set(alias, answers);
      const key = [...own.values()].join();
      const before = answers.get(key);
      if (before !== undefined) return before;
      const returned = returns;
      statistics.aliasesFollowed++;
      following.add(alias);
      const answer = same(alias.type, own);
      following.delete(alias);
      // A no that rests on where the question came from is not kept.
      if (answer || returns === returned) answers.set(key, answer);
      return answer;
    }
    const scopes = new Map<Scope, Given>();
    /** What is given in a scope, asked where each argument is written: once,
     * as every parameter can pass on those of the scope around it. */
    const givenIn = (scope: Scope): Given => {
      const before = scopes.get(scope);
      if (before) return before;
      statistics.scopesAnswered++;
      const answers = new Map<ts.Declaration, boolean>();
      // A default is written among the parameters before it: in this scope.
      scopes.set(scope, answers);
      for (const [parameter, { type, scope: outer }] of scope)
        answers.set(parameter, same(type, givenIn(outer)));
      return answers;
    };
    return same(asked, givenIn(scope));
  }
  /** The places that write a member of a written type: in an alias's own right
   * side, an interface or a class, through all it is put together of.
   * Undefined where a part cannot be looked into. */
  function placesOf(member: ts.Declaration, from: Place): Place[] | undefined {
    const found: Place[] = [];
    let steps = 0;
    const look = ({ type, scope }: Place): boolean => {
      // Far more than is ever written: a type that names itself has no end.
      if (++steps > 500 || !type) return false;
      if (ts.isParenthesizedTypeNode(type))
        return look({ type: type.type, scope });
      if (ts.isIntersectionTypeNode(type))
        return type.types.every((part) => look({ type: part, scope }));
      const at = { type: writtenType(member), scope };
      if (ts.isTypeLiteralNode(type)) {
        if (member.parent === type) found.push(at);
        return true;
      }
      if (
        !ts.isTypeReferenceNode(type) &&
        !ts.isExpressionWithTypeArguments(type)
      )
        return false;
      return declaredBy(type).every((declaration) => {
        if (ts.isTypeParameterDeclaration(declaration)) {
          const argument = scope.get(declaration);
          return !!argument && look(argument);
        }
        const alias = ts.isTypeAliasDeclaration(declaration);
        if (!alias && !ts.isInterfaceDeclaration(declaration)) return false;
        const own: Map<ts.Declaration, Place> = new Map();
        declaration.typeParameters?.forEach((parameter, index) => {
          const argument = type.typeArguments?.[index];
          own.set(
            parameter,
            argument
              ? { type: argument, scope }
              : { type: parameter.default, scope: own },
          );
        });
        if (alias) return look({ type: declaration.type, scope: own });
        if (member.parent === declaration) found.push({ ...at, scope: own });
        // What it extends can have the member too.
        return (declaration.heritageClauses ?? []).every(({ types }) =>
          types.every((each) => look({ type: each, scope: own })),
        );
      });
    };
    return look(from) && found.length ? found : undefined;
  }
  /** Where the type of a call's result, or of a member of it, is written. */
  function writtenAt(value: ts.Expression): Place[] | undefined {
    if (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value))
      return writtenAt(value.expression);
    if (ts.isPropertyAccessExpression(value)) {
      const declarations = checker.getSymbolAtLocation(
        value.name,
      )?.declarations;
      const [member] = declarations ?? [];
      if (declarations?.length !== 1 || !ts.isPropertySignature(member!))
        return undefined;
      const places = writtenAt(value.expression)?.map((place) =>
        placesOf(member, place),
      );
      return places?.every((each) => !!each) ? places.flat() : undefined;
    }
    if (!ts.isCallExpression(value) || mergedIn(value).length) return undefined;
    const { declaration } = checker.getResolvedSignature(value) ?? {};
    return (
      declaration && [{ type: writtenType(declaration), scope: new Map() }]
    );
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
        sameMembers({ type: writtenType(declaration), scope: new Map() }) &&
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
      (members[0]!.declarations!.every((member) =>
        sameMembers({ type: writtenType(member), scope: new Map() }),
      ) ||
        writtenAt(value)?.every(sameMembers))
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
