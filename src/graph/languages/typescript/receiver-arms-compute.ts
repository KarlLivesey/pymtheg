// SPDX-License-Identifier: MIT
/**
 * The arms of one expression: the walk's step over each kind of expression,
 * and the generic-instance checks its `new` and member steps use.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import {
  type Arm,
  type Arms,
  declarationsOf,
  NO_ARMS,
  receiverStatistics,
  signatureDeclaration,
  skipValue,
  type Walk,
} from "./receiver-arms-walk.js";

/** Primitive types, literals included: no member of theirs differs. */
const PRIMITIVE_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Void |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Null;

export function expressionSteps(w: Walk) {
  const { guarded, values, leaf, merge, checker, options, typeAt } = w;

  /** The arms of the value `expression` evaluates to. */
  function arms(expression: ts.Expression): Arms {
    return guarded(values, expression, () => compute(expression));
  }

  function compute(node: ts.Expression): Arms {
    receiverStatistics.expressions++;
    const value = skipValue(node);
    if (value !== node) return arms(value);
    // `x as const` keeps the value (`[pick ? one : two] as const`); any
    // other assertion writes a type.
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      ts.isConstTypeReference(node.type)
    )
      return arms(node.expression);
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
      return leaf(node);
    if (ts.isConditionalExpression(node))
      return merge([arms(node.whenTrue), arms(node.whenFalse)]);
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      // `x ??= y` and `x ||= y` are `x ?? y` and `x || y` (C-41 review 3).
      if (
        operator === ts.SyntaxKind.QuestionQuestionToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionEqualsToken ||
        operator === ts.SyntaxKind.BarBarEqualsToken
      ) {
        // A left side that is never nullish (`??`) or never falsy (`||`,
        // only objects) is the value.
        const left = checker.getTypeAtLocation(node.left);
        // A type parameter (or another instantiable type) is as nullable as
        // its constraint; one without a constraint may be anything (C-41
        // review 4: `read<T extends typeof one | undefined>(item: T)`).
        const spread = (type: ts.Type): readonly ts.Type[] => {
          if (type.isUnion()) return type.types.flatMap(spread);
          if (type.flags & ts.TypeFlags.Instantiable) {
            const constraint = checker.getBaseConstraintOfType(type);
            return constraint && constraint !== type
              ? spread(constraint)
              : [checker.getUnknownType()];
          }
          return [type];
        };
        const parts = spread(left);
        // Without strictNullChecks a type never shows `null` or `undefined`,
        // so neither operator can rule out the right side.
        const strict = !!(
          options.strictNullChecks ??
          (options.strict && options.strictNullChecks !== false)
        );
        const nullish =
          operator === ts.SyntaxKind.QuestionQuestionToken ||
          operator === ts.SyntaxKind.QuestionQuestionEqualsToken;
        const always =
          strict &&
          parts.every((part) =>
            nullish
              ? !(
                  part.flags &
                  (ts.TypeFlags.Undefined |
                    ts.TypeFlags.Null |
                    ts.TypeFlags.Void |
                    ts.TypeFlags.Any |
                    ts.TypeFlags.Unknown)
                )
              : !!(part.flags & ts.TypeFlags.Object),
          );
        return always
          ? arms(node.left)
          : merge([arms(node.left), arms(node.right)]);
      }
      // `x &&= y` is `x && y`.
      if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
        operator === ts.SyntaxKind.CommaToken ||
        operator === ts.SyntaxKind.EqualsToken
      )
        return arms(node.right);
      // Arithmetic, comparison, `in`, `instanceof`: a primitive. Any other
      // operator whose value is not a primitive is not followed.
      return typeAt(node).flags & PRIMITIVE_FLAGS ? leaf(node) : undefined;
    }
    if (ts.isArrayLiteralExpression(node))
      return [{ type: typeAt(node), array: node }];
    if (ts.isObjectLiteralExpression(node))
      return [{ type: typeAt(node), literal: node }];
    if (
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isClassExpression(node) ||
      ts.isLiteralExpression(node) ||
      ts.isTemplateExpression(node) ||
      ts.isPrefixUnaryExpression(node) ||
      ts.isPostfixUnaryExpression(node) ||
      ts.isTypeOfExpression(node) ||
      ts.isDeleteExpression(node) ||
      ts.isMetaProperty(node) ||
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node) ||
      node.kind === ts.SyntaxKind.ThisKeyword ||
      node.kind === ts.SyntaxKind.SuperKeyword ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    )
      return leaf(node);
    if (ts.isVoidExpression(node)) return NO_ARMS;
    // A tagged template is a call; `yield` takes the generator's next value,
    // a type its signature writes.
    if (ts.isTaggedTemplateExpression(node)) {
      const declaration = signatureDeclaration(
        checker.getResolvedSignature(node),
      );
      return !declaration ||
        ts.isJSDocSignature(declaration) ||
        declaration.type
        ? leaf(node)
        : undefined;
    }
    if (ts.isYieldExpression(node)) return leaf(node);
    if (ts.isAwaitExpression(node)) {
      const inner = arms(node.expression);
      if (!inner || inner.length > 1) return undefined;
      // A generic result stays one (`await load(pick ? a : b)`).
      const generic = inner[0]?.generic;
      if (generic) {
        const awaited = checker.getAwaitedType(generic);
        return awaited ? [{ type: typeAt(node), generic: awaited }] : undefined;
      }
      if (inner[0] && (inner[0].array || inner[0].items)) return inner;
      return leaf(node);
    }
    if (ts.isIdentifier(node)) return w.identifier(node);
    if (ts.isPropertyAccessExpression(node))
      return w.property(
        arms(node.expression),
        node.name.text,
        node,
        node.expression,
      );
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      if (ts.isStringLiteralLike(key) && !ts.isNumericLiteral(key))
        return w.property(
          arms(node.expression),
          key.text,
          node,
          node.expression,
        );
      const index = ts.isNumericLiteral(key) ? Number(key.text) : undefined;
      return w.element(arms(node.expression), index, node, node.expression);
    }
    if (ts.isCallExpression(node)) return w.call(node);
    if (ts.isNewExpression(node)) {
      // Generic when the constructed class itself has type parameters
      // inferred here; a constructor inherited from a generic base class has
      // them fixed by the `extends` clause.
      const generic = !node.typeArguments && constructsGeneric(node);
      const callee = arms(node.expression);
      if (!callee) return undefined;
      // `new (pick ? A : B)()`: each class's instance, when each arm is a
      // class with one construct signature and no type parameters (C-41
      // review 4: the checker names the first class's member).
      if (callee.length > 1) {
        const instances: Arm[] = [];
        for (const arm of callee) {
          if (arm.array || arm.items || arm.literal || arm.generic)
            return undefined;
          const signatures = arm.type.getConstructSignatures();
          if (
            signatures.length !== 1 ||
            signatures[0]!.getTypeParameters()?.length
          )
            return undefined;
          instances.push({ type: signatures[0]!.getReturnType() });
        }
        return instances;
      }
      if (generic && !w.argumentsUnreduced(node)) {
        const declared = constructedType(node);
        return declared
          ? [{ type: typeAt(node), generic: declared }]
          : undefined;
      }
      return leaf(node);
    }
    return undefined;
  }

  /** The constructed class's type as declared, type parameters open. */
  function constructedType(node: ts.NewExpression): ts.Type | undefined {
    let symbol = checker.getSymbolAtLocation(node.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return symbol && declarationsOf(symbol).some(ts.isClassLike)
      ? checker.getDeclaredTypeOfSymbol(symbol)
      : undefined;
  }

  /** Whether `member` is an instantiation, not its declaration's own symbol. */
  function instantiatedMember(member: ts.Symbol): boolean {
    const declaration = declarationsOf(member)[0];
    if (!declaration) return false;
    // A shorthand property's name resolves to its value, not the member: a
    // transient member is the checker's (instantiated) copy (C-41 review 3,
    // `return { current }` in a generic helper).
    if (ts.isShorthandPropertyAssignment(declaration))
      return !!(member.flags & ts.SymbolFlags.Transient);
    const name = (declaration as ts.NamedDeclaration).name;
    const own = name && checker.getSymbolAtLocation(name);
    return !!own && own !== member;
  }

  function sameDeclarations(one: ts.Symbol, other: ts.Symbol): boolean {
    const a = declarationsOf(one);
    const b = new Set(declarationsOf(other));
    return a.length === b.size && a.every((declaration) => b.has(declaration));
  }

  function constructsGeneric(node: ts.NewExpression): boolean {
    let symbol = checker.getSymbolAtLocation(node.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declarations = declarationsOf(symbol);
    const known = declarations.filter(
      (declaration) =>
        ts.isClassLike(declaration) || ts.isInterfaceDeclaration(declaration),
    );
    // An unknown constructor (a value of a constructor type): its resolved
    // signature decides.
    if (!known.length) {
      const declaration = signatureDeclaration(
        checker.getResolvedSignature(node),
      );
      return (
        !!declaration &&
        !ts.isJSDocSignature(declaration) &&
        !!(
          declaration.typeParameters?.length ||
          (ts.isClassLike(declaration.parent) &&
            declaration.parent.typeParameters?.length)
        )
      );
    }
    return known.some((declaration) => !!declaration.typeParameters?.length);
  }

  return { arms, sameDeclarations, instantiatedMember };
}
