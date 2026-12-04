// SPDX-License-Identifier: MIT
import ts from "typescript";
import {
  type Judged,
  DENY_TYPE,
  ALIAS_LIMIT,
  TYPE_PARAMETERS,
  THIS_ENVIRONMENT,
  CLEAN,
  EMPTY,
  failed,
  table,
  kindName,
  type TypeContext,
  HANDLED,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";

/** Type nodes judged under an environment of type parameters. */
export function createJudgeTypes(
  judge: JudgeScope,
): Pick<JudgeScope, "type" | "valueKeyOf" | "typeAt" | "fromType"> {
  const { checker, input } = judge;

  // ---------------- types ----------------
  function type(node: ts.TypeNode, context: TypeContext): Judged {
    const handler = TYPES.get(node.kind);
    return handler
      ? judge.nested(() => handler(node, context))
      : judge.unhandled(DENY_TYPE, "type", kindName(node.kind));
  }
  const keyword = () => CLEAN;
  const inner = (
    node: ts.TypeNode & { type: ts.TypeNode },
    context: TypeContext,
  ) => type(node.type, context);
  const TYPES = table<ts.TypeNode, TypeContext>({
    AnyKeyword: keyword,
    UnknownKeyword: keyword,
    NumberKeyword: keyword,
    BigIntKeyword: keyword,
    BooleanKeyword: keyword,
    StringKeyword: keyword,
    SymbolKeyword: keyword,
    VoidKeyword: keyword,
    UndefinedKeyword: keyword,
    NeverKeyword: keyword,
    ObjectKeyword: keyword,
    IntrinsicKeyword: keyword,
    LiteralType: keyword,
    TypePredicate: keyword,
    ThisType: (node, context) =>
      THIS_ENVIRONMENT && context.self ? context.self : thisOf(node),
    TypeReference: (node, context) => {
      const reference = node as ts.TypeReferenceNode;
      return referenceType(
        reference.typeName,
        reference.typeArguments,
        context,
      );
    },
    ExpressionWithTypeArguments: (node, context) => {
      const reference = node as ts.ExpressionWithTypeArguments;
      return ts.isIdentifier(reference.expression) ||
        ts.isPropertyAccessExpression(reference.expression)
        ? referenceType(
            reference.expression as ts.EntityNameExpression,
            reference.typeArguments,
            context,
          )
        : judge.unhandled(DENY_TYPE, "type", "heritage expression");
    },
    ArrayType: (node, context) =>
      judge.container(isReadonly(node) ? "ReadonlyArray" : "Array", () =>
        type((node as ts.ArrayTypeNode).elementType, {
          ...context,
          at: undefined,
        }),
      ),
    TupleType: (node, context) => {
      // From the first rest element on, every index has the rest's type.
      const elements: Judged[] = [];
      let rest: Judged | undefined;
      for (const element of (node as ts.TupleTypeNode).elements) {
        const isRest =
          ts.isRestTypeNode(element) ||
          (ts.isNamedTupleMember(element) && !!element.dotDotDotToken);
        const judged = type(element, { ...context, at: undefined });
        if (isRest || rest)
          rest = judge.join([
            rest ?? CLEAN,
            isRest ? judge.elementOf(judged) : judged,
          ]);
        else elements.push(judged);
      }
      return { k: "tuple", elements, rest };
    },
    NamedTupleMember: (node, context) =>
      inner(node as ts.NamedTupleMember, context),
    OptionalType: (node, context) =>
      inner(node as ts.OptionalTypeNode, context),
    RestType: (node, context) => inner(node as ts.RestTypeNode, context),
    ParenthesizedType: (node, context) =>
      inner(node as ts.ParenthesizedTypeNode, context),
    FunctionType: (node, context) => ({
      k: "function",
      decls: [node as ts.FunctionTypeNode],
      env: context.env,
      self: context.self,
    }),
    ConstructorType: (node, context) => ({
      k: "function",
      decls: [node as ts.ConstructorTypeNode],
      env: context.env,
      self: context.self,
    }),
    TypeLiteral: (node, context) => ({
      k: "literal",
      node: node as ts.TypeLiteralNode,
      env: context.env,
      self: context.self,
    }),
    UnionType: (node, context) =>
      judge.join(
        (node as ts.UnionTypeNode).types.map((part) =>
          type(part, { ...context, at: undefined }),
        ),
      ),
    IntersectionType: (node, context) =>
      judge.join(
        (node as ts.IntersectionTypeNode).types.map((part) =>
          type(part, { ...context, at: undefined }),
        ),
      ),
    TypeOperator: (node, context) => {
      const operator = node as ts.TypeOperatorNode;
      return operator.operator === ts.SyntaxKind.ReadonlyKeyword
        ? type(operator.type, context)
        : computation(node, context);
    },
    ConditionalType: computationHandler,
    MappedType: computationHandler,
    IndexedAccessType: computationHandler,
    InferType: computationHandler,
    TemplateLiteralType: computationHandler,
    TypeQuery: (node, context) => {
      // C-60 review: `typeof f`, with `f` a function, is the function: a
      // call through it is judged as a direct call to `f` is, signature
      // choice and all. Otherwise the checker's type stands, as for any
      // computation over clean inputs.
      const query = node as ts.TypeQueryNode;
      if (!query.typeArguments && ts.isIdentifier(query.exprName)) {
        let symbol = checker.getSymbolAtLocation(query.exprName);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias)
          symbol = checker.getAliasedSymbol(symbol);
        if (symbol && symbol.flags & ts.SymbolFlags.Function)
          return judge.expression(query.exprName);
      }
      return computationHandler(node, context);
    },
    ImportType: (node, context) => {
      const imported = node as ts.ImportTypeNode;
      const argument = ts.isLiteralTypeNode(imported.argument)
        ? imported.argument.literal
        : undefined;
      if (argument && input.failedModule(argument))
        return failed("an import type of the failed file");
      return computation(node, context);
    },
  });
  HANDLED.types = [...TYPES.keys()].map(kindName);
  function isReadonly(node: ts.Node): boolean {
    return (
      ts.isTypeOperatorNode(node.parent) &&
      node.parent.operator === ts.SyntaxKind.ReadonlyKeyword
    );
  }
  function computationHandler(node: ts.TypeNode, context: TypeContext) {
    return computation(node, context);
  }
  /**
   * (iii) A computation is FAILED iff a type parameter or type reference
   * anywhere inside it is tainted under the environment; otherwise its
   * inputs are clean and the checker's answer stands (R-2).
   */
  // C-47: a computation's judgement depends only on its node, its
  // environment, `self` and the aliases being expanded (a recursive alias's
  // rule reads every bound value), so it is memoised per program by those,
  // unless it met a value or a taint check in progress outside itself.
  const computations = new Map<string, Judged>();
  const valueKeyOf = (value: Judged): string => {
    const key = judge.cycleKey(value);
    return typeof key === "string" ? `(${key})` : `#${judge.idOf(key)}`;
  };
  function computation(node: ts.TypeNode, context: TypeContext): Judged {
    if (context.at) return computationUncached(node, context);
    const start = judge.flight;
    const keyed = judge.settled(start, () =>
      [
        judge.idOf(node),
        context.self ? valueKeyOf(context.self) : "",
        [...context.visiting].map(judge.idOf).sort().join(","),
        judge
          .relevant(context.env, [node])
          .map(
            ([symbol, value]) => `${judge.idOf(symbol)}=${valueKeyOf(value())}`,
          )
          .sort()
          .join(","),
      ].join("|"),
    );
    if (keyed.final) {
      const known = computations.get(keyed.value);
      if (known) return known;
    }
    const computed = judge.settled(start, () =>
      computationUncached(node, context),
    );
    if (keyed.final && computed.final)
      computations.set(keyed.value, computed.value);
    return computed.value;
  }
  function computationUncached(
    node: ts.TypeNode,
    context: TypeContext,
  ): Judged {
    let found = false;
    const inside = { ...context, at: undefined };
    const visit = (child: ts.Node): void => {
      if (found) return;
      if (
        ts.isTypeReferenceNode(child) ||
        ts.isExpressionWithTypeArguments(child)
      ) {
        found = judge.tainted(type(child, inside));
        return;
      }
      if (ts.isTypeQueryNode(child)) {
        found = judge.tainted(judge.expression(child.exprName));
        if (!found) child.typeArguments?.forEach(visit);
        return;
      }
      if (ts.isImportTypeNode(child)) {
        const argument = ts.isLiteralTypeNode(child.argument)
          ? child.argument.literal
          : undefined;
        found = !!argument && !!input.failedModule(argument);
        if (!found && child.qualifier) {
          const symbol0 = judge.symbolAt(child.qualifier);
          found = !!symbol0 && judge.seed(symbol0);
        }
        if (!found) child.typeArguments?.forEach(visit);
        return;
      }
      if (child.kind === ts.SyntaxKind.ThisType) {
        found = judge.tainted(
          THIS_ENVIRONMENT && context.self ? context.self : thisOf(child),
        );
        return;
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    if (found) return failed("a type-level computation over a tainted input");
    // Clean inputs: the checker's own derivation stands.
    if (context.at) return fromType(typeAt(context.at));
    if (!mentionsTypeParameter(node, context)) {
      try {
        return fromType(checker.getTypeFromTypeNode(node));
      } catch (error) {
        judge.overflow(error);
        return judge.unhandled(DENY_TYPE, "type", "computation without a type");
      }
    }
    return {
      k: "opaque",
      why: "a computation over substituted type parameters, not at an expression",
    };
  }
  function mentionsTypeParameter(node: ts.Node, context: TypeContext): boolean {
    let found = false;
    const visit = (child: ts.Node): void => {
      if (found) return;
      if (child.kind === ts.SyntaxKind.ThisType) found = !!context.self;
      else if (ts.isTypeReferenceNode(child)) {
        const symbol = judge.symbolAt(
          ts.isQualifiedName(child.typeName)
            ? child.typeName.right
            : child.typeName,
        );
        if (
          symbol &&
          symbol.flags & ts.SymbolFlags.TypeParameter &&
          context.env.has(symbol)
        )
          found = true;
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    return found;
  }
  function typeAt(node: ts.Node): ts.Type {
    return checker.getTypeAtLocation(node);
  }
  function referenceType(
    name: ts.EntityName | ts.EntityNameExpression,
    args: readonly ts.TypeNode[] | undefined,
    context: TypeContext,
  ): Judged {
    const right = ts.isIdentifier(name)
      ? name
      : ts.isQualifiedName(name)
        ? name.right
        : (name as ts.PropertyAccessExpression).name;
    const leftmost = (node: ts.Node): ts.Identifier | undefined =>
      ts.isIdentifier(node)
        ? node
        : ts.isQualifiedName(node)
          ? leftmost(node.left)
          : ts.isPropertyAccessExpression(node)
            ? leftmost(node.expression)
            : undefined;
    const symbol0 = judge.symbolAt(right);
    const left = leftmost(name);
    if (!symbol0 || judge.unknownSymbol(symbol0)) {
      const leftSymbol = left && judge.symbolAt(left);
      if (left && leftSymbol && judge.seed(leftSymbol))
        return failed(`binding ${leftSymbol.name}`);
      return (left && judge.unread(left.text)) || judge.unread(right.text)
        ? failed(`name ${right.text} declared in the failed file`)
        : CLEAN;
    }
    if (judge.seed(symbol0)) return failed(`binding ${symbol0.name}`);
    const symbol = judge.resolved(symbol0);
    if (!symbol.declarations?.length)
      return judge.unread(right.text)
        ? failed(`name ${right.text} declared in the failed file`)
        : CLEAN;
    if (symbol.flags & ts.SymbolFlags.TypeParameter)
      return typeParameter(symbol, context);
    const alias = symbol.declarations.find(ts.isTypeAliasDeclaration);
    if (alias) {
      // C-47: a recursive reference's inputs are its own type arguments
      // (the alias's body names nothing else that varies); the rest of the
      // alias is judged at its first expansion.
      if (context.visiting.has(alias))
        return (args ?? []).some((argument) =>
          judge.tainted(type(argument, { ...context, at: undefined })),
        )
          ? failed("a recursive type alias over a tainted input")
          : CLEAN;
      if (ALIAS_LIMIT && context.visiting.size >= ALIAS_LIMIT) return CLEAN;
      const env = judge.bind(
        alias.typeParameters ?? [],
        args,
        context,
        context.env,
      );
      return type(alias.type, {
        env,
        self: context.self,
        visiting: new Set(context.visiting).add(alias),
        at: context.at,
      });
    }
    if (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))
      return {
        k: "object",
        symbol,
        env: judge.bind(judge.typeParametersOf(symbol), args, context, EMPTY),
      };
    if (symbol.flags & (ts.SymbolFlags.Enum | ts.SymbolFlags.EnumMember))
      return CLEAN;
    return judge.unhandled(DENY_TYPE, "type", `reference to ${symbol.name}`);
  }
  const resolvingParameters = new Map<ts.Symbol, number>();
  function typeParameter(symbol: ts.Symbol, context: TypeContext): Judged {
    if (TYPE_PARAMETERS === "all") return failed("a type parameter");
    if (TYPE_PARAMETERS === "none") return CLEAN;
    const bound = context.env.get(symbol);
    if (bound) return bound();
    // Unbound (abstract, as inside its own declaration): its constraint.
    // Re-entered through its own constraint: that occurrence adds no input
    // the outer one does not already have (provisional: a cycle).
    const at = resolvingParameters.get(symbol);
    if (at !== undefined) {
      judge.hit(at);
      return CLEAN;
    }
    const declaration = symbol.declarations?.find(
      ts.isTypeParameterDeclaration,
    );
    const constraint =
      declaration &&
      (declaration.constraint ??
        ts.getEffectiveConstraintOfTypeParameter(declaration));
    if (!constraint) return CLEAN;
    const index = judge.flight++;
    resolvingParameters.set(symbol, index);
    try {
      return judge.settled(index, () =>
        type(constraint, { ...context, at: undefined }),
      ).value;
    } finally {
      resolvingParameters.delete(symbol);
      judge.flight--;
    }
  }
  /**
   * A type the checker derived from untainted inputs. C-47: one judgement
   * per checker type, so a recursive type (`ReactNode`, which contains
   * `Iterable<ReactNode>`) meets itself again by identity.
   */
  const fromTypes = new Map<ts.Type, Judged>();
  function fromType(target: ts.Type): Judged {
    const known = fromTypes.get(target);
    if (known) return known;
    const judged = fromTypeUncached(target);
    fromTypes.set(target, judged);
    return judged;
  }
  function fromTypeUncached(target: ts.Type): Judged {
    judge.charge(1);
    const primitive =
      ts.TypeFlags.Any |
      ts.TypeFlags.Unknown |
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.BigIntLike |
      ts.TypeFlags.ESSymbolLike |
      ts.TypeFlags.Void |
      ts.TypeFlags.Undefined |
      ts.TypeFlags.Null |
      ts.TypeFlags.Never |
      ts.TypeFlags.EnumLike |
      ts.TypeFlags.NonPrimitive |
      ts.TypeFlags.TypeParameter |
      ts.TypeFlags.Index;
    if (target.flags & primitive) return CLEAN;
    if (target.isUnionOrIntersection())
      return judge.join(target.types.map((part) => fromType(part)));
    if (target.flags & ts.TypeFlags.Object) {
      if (checker.isTupleType(target))
        return {
          k: "tuple",
          elements: checker
            .getTypeArguments(target as ts.TypeReference)
            .map((part) => fromType(part)),
        };
      const symbol = target.getSymbol();
      const objectFlags = (target as ts.ObjectType).objectFlags;
      if (
        symbol &&
        symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface) &&
        !(objectFlags & ts.ObjectFlags.Anonymous)
      ) {
        const args =
          objectFlags & ts.ObjectFlags.Reference
            ? checker.getTypeArguments(target as ts.TypeReference)
            : [];
        const env = new Map<ts.Symbol, () => Judged>();
        judge.typeParametersOf(symbol).forEach((parameter, index) => {
          const parameterSymbol = judge.symbolAt(parameter.name);
          const argument = args[index];
          if (parameterSymbol)
            env.set(
              parameterSymbol,
              judge.lazy(() => (argument ? fromType(argument) : CLEAN)),
            );
        });
        return { k: "object", symbol, env };
      }
      if (symbol && symbol.flags & ts.SymbolFlags.Class)
        return { k: "static", symbol };
      return { k: "checked", type: target };
    }
    return { k: "checked", type: target };
  }
  function thisOf(node: ts.Node): Judged {
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isClassLike(at) || ts.isInterfaceDeclaration(at)) {
        const symbol = at.name ? judge.symbolAt(at.name) : undefined;
        return symbol
          ? { k: "object", symbol, env: EMPTY }
          : judge.unhandled(DENY_TYPE, "type", "this of an anonymous class");
      }
      if (ts.isTypeLiteralNode(at))
        return { k: "literal", node: at, env: EMPTY };
    }
    return judge.unhandled(DENY_TYPE, "type", "this outside a class");
  }
  return { type, valueKeyOf, typeAt, fromType };
}
