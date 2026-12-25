// SPDX-License-Identifier: MIT
/**
 * Where the type of a receiver is written, for a member call whose receiver
 * the walk cannot follow to every value (receiver-arms.ts).
 *
 * What is written down stands; what was put together may have been put
 * together otherwise later. So the receiver is read backwards, from a member
 * to what it is read from, up to the first place that writes a type: an
 * annotation, a declared result, a cast, a class that `new` names. A function
 * without a declared result is gone through where it has one `return` and no
 * other can be in the name it is called through (`fixedFunction`). The member that the compiler names stands
 * if that written type declares it, itself or through the types that it
 * names. One that only a type argument brings in was inferred, and can stand
 * for another of its shape (C-41).
 *
 * The property of an object that code puts together, or the field of a class,
 * can be given another value later. It counts only where a written type stands at its end: whatever is
 * put there then has that type too. A cast ends the way like any other type:
 * what it says is what a reader is told, whatever it was before.
 */
import ts from "typescript";
import { staticName } from "./object-producers.js";
import { declarationsOf, noteRead, skipValue } from "./receiver-arms-walk.js";

/** Where the way back ends. */
type Origin =
  /** A type as it is written, or the class of a `new`. */
  | ts.TypeNode
  | ts.ClassLikeDeclaration
  /** The object that a function returns. */
  | ts.ObjectLiteralExpression;
type TypeDeclaration =
  | ts.TypeAliasDeclaration
  | ts.InterfaceDeclaration
  | ts.ClassLikeDeclaration;
/** What TypeScript 5.9 has of this without declaring it. */
const { getCheckFlags, CheckFlags } = ts as typeof ts & {
  getCheckFlags: (symbol: ts.Symbol) => number;
  CheckFlags: { Mapped: number };
};
/** A member of a union or an intersection, made of its types' members. */
type Combined = ts.Symbol & {
  links?: { containingType?: ts.UnionOrIntersectionType };
};
const isTypeDeclaration = (node: ts.Node): node is TypeDeclaration =>
  ts.isTypeAliasDeclaration(node) ||
  ts.isInterfaceDeclaration(node) ||
  ts.isClassLike(node);

/** Whether the constructor of a field's class gives it a value too, which it
 * may do where the field is `readonly`. */
function isSetInConstructor(field: ts.PropertyDeclaration): boolean {
  const name = field.name.getText();
  const visit = (node: ts.Node): boolean =>
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      node.left.name.text === name) ||
    !!ts.forEachChild(node, visit);
  return field.parent.members.some(
    (member) => ts.isConstructorDeclaration(member) && visit(member),
  );
}

/** Whether a property has the type of a value that code put there, and not
 * one that is written. */
const isInferred = (declaration: ts.Declaration): boolean =>
  ts.isPropertyAssignment(declaration) ||
  ts.isShorthandPropertyAssignment(declaration) ||
  ts.isBinaryExpression(declaration) ||
  ts.isPropertyAccessExpression(declaration) ||
  ((ts.isPropertyDeclaration(declaration) ||
    ts.isGetAccessorDeclaration(declaration)) &&
    !declaration.type);

/** The most steps back: a longer way, or a circle, has no answer. */
const MAX_STEPS = 24;

export function receiverOrigins(checker: ts.TypeChecker) {
  const named = new WeakMap<ts.Node, readonly TypeDeclaration[]>();
  const returns = new WeakMap<ts.Node, ts.Expression | null>();

  const behind = (symbol: ts.Symbol | undefined) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const symbolAt = (node: ts.Node) => behind(checker.getSymbolAtLocation(node));
  /** The one declaration of a value. */
  const valueOf = (symbol: ts.Symbol | undefined) => {
    const values = declarationsOf(symbol).filter(
      (one) => ts.isClassLike(one) || !isTypeDeclaration(one),
    );
    return values.length === 1 ? values[0] : undefined;
  };
  /** The members that one of a union or an intersection is made of. */
  function partsOf(symbol: ts.Symbol): readonly ts.Symbol[] {
    const { containingType } = (symbol as Combined).links ?? {};
    if (!containingType) return [symbol];
    return containingType.types.flatMap((type) => {
      const part = checker.getPropertyOfType(type, symbol.name);
      return part ? partsOf(part) : [];
    });
  }
  /** Whether a type makes this property out of another type's: its
   * declaration is the other's, and says nothing of its own type. */
  const isMapped = (symbol: ts.Symbol) =>
    !!(getCheckFlags(symbol) & CheckFlags.Mapped);

  /** Where the type of a member is written: by its own declaration, or by
   * the type of what it is read from. That one says nothing of a member whose
   * own type is inferred, whatever else it names. */
  function ofMember(
    member: ts.Symbol | undefined,
    holder: () => Origin | undefined,
    steps: number,
  ): Origin | undefined {
    const own = (member ? partsOf(member) : []).filter(
      (part) => !isMapped(part),
    );
    if (!own.length) return holder();
    return (
      ofDeclaration(valueOf(member), steps) ??
      (own.some((part) => declarationsOf(part).some(isInferred))
        ? undefined
        : holder())
    );
  }

  /** What the only `return` of a function gives. */
  function onlyReturn(fn: ts.SignatureDeclaration): ts.Expression | undefined {
    const known = returns.get(fn);
    if (known !== undefined) return known ?? undefined;
    const body = (fn as ts.FunctionLikeDeclaration).body;
    const found: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression)
        found.push(node.expression);
      else ts.forEachChild(node, visit);
    };
    if (body && !(fn as ts.FunctionLikeDeclaration).asteriskToken)
      if (ts.isBlock(body)) ts.forEachChild(body, visit);
      else found.push(body);
    const only = found.length === 1 ? found[0]! : null;
    returns.set(fn, only);
    return only ?? undefined;
  }

  /** Where the type of the value that `declaration` declares is written. */
  function ofDeclaration(
    declaration: ts.Declaration | undefined,
    steps: number,
  ): Origin | undefined {
    if (!declaration) return undefined;
    noteRead(declaration);
    if (
      (ts.isVariableDeclaration(declaration) ||
        ts.isParameter(declaration) ||
        ts.isPropertyDeclaration(declaration) ||
        ts.isPropertySignature(declaration) ||
        ts.isGetAccessorDeclaration(declaration)) &&
      declaration.type
    )
      return declaration.type;
    if (ts.isClassLike(declaration)) return declaration;
    if (ts.isVariableDeclaration(declaration))
      return ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
        ? ofValue(declaration.initializer, steps)
        : undefined;
    if (ts.isExportAssignment(declaration))
      return ofValue(declaration.expression, steps);
    if (ts.isBindingElement(declaration)) return ofTaken(declaration, steps);
    const put =
      ts.isPropertyAssignment(declaration) ||
      ts.isPropertyDeclaration(declaration)
        ? ofValue(declaration.initializer, steps)
        : ts.isGetAccessorDeclaration(declaration)
          ? ofValue(onlyReturn(declaration), steps)
          : ts.isShorthandPropertyAssignment(declaration)
            ? ofDeclaration(
                valueOf(
                  behind(
                    checker.getShorthandAssignmentValueSymbol(declaration),
                  ),
                ),
                steps,
              )
            : undefined;
    return put && ts.isTypeNode(put) ? put : undefined;
  }

  /** `ofDeclaration` for a name that a pattern takes out of a value. */
  function ofTaken(element: ts.BindingElement, steps: number) {
    const name = staticName(element.propertyName ?? element.name);
    if (
      name === undefined ||
      element.initializer ||
      element.dotDotDotToken ||
      !ts.isObjectBindingPattern(element.parent)
    )
      return undefined;
    const member = checker.getPropertyOfType(
      checker.getTypeAtLocation(element.parent),
      name,
    );
    return ofMember(
      member,
      () => ofDeclaration(element.parent.parent, steps),
      steps,
    );
  }

  /** Where the type of a value is written, going back from it. */
  function ofValue(
    value: ts.Expression | undefined,
    steps: number,
  ): Origin | undefined {
    if (!value || steps >= MAX_STEPS) return undefined;
    steps++;
    const node = skipValue(value);
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
      return ts.isConstTypeReference(node.type)
        ? ofValue(node.expression, steps)
        : node.type;
    if (ts.isAwaitExpression(node)) return ofValue(node.expression, steps);
    if (ts.isObjectLiteralExpression(node)) return node;
    if (ts.isIdentifier(node))
      return ofDeclaration(valueOf(symbolAt(node)), steps);
    if (ts.isPropertyAccessExpression(node))
      return ofMember(
        symbolAt(node.name),
        () => ofValue(node.expression, steps),
        steps,
      );
    if (ts.isNewExpression(node)) return ofNew(node.expression);
    if (!ts.isCallExpression(node)) return undefined;
    const callee = checker.getResolvedSignature(node)?.declaration;
    if (!callee || ts.isJSDocSignature(callee)) return undefined;
    noteRead(callee);
    if (callee.type) return callee.type;
    return fixedFunction(node.expression, steps) === callee
      ? ofValue(onlyReturn(callee), steps)
      : undefined;
  }

  /** The function that an expression is, where no other value can be in the
   * name it is called through: a function by its declaration, a class's
   * method, a constant or a `readonly` field that was given such a function,
   * or what a call of one gives. */
  function fixedFunction(
    called: ts.Expression,
    steps: number,
  ): ts.SignatureDeclaration | undefined {
    if (steps >= MAX_STEPS) return undefined;
    steps++;
    const node = skipValue(called);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
    if (ts.isCallExpression(node)) {
      const maker = fixedFunction(node.expression, steps);
      const given = maker && onlyReturn(maker);
      return given && fixedFunction(given, steps);
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node))
      return undefined;
    const declaration = valueOf(
      symbolAt(ts.isIdentifier(node) ? node : node.name),
    );
    if (!declaration) return undefined;
    noteRead(declaration);
    if (ts.isFunctionDeclaration(declaration)) return declaration;
    if (ts.isMethodDeclaration(declaration))
      return ts.isClassLike(declaration.parent) ? declaration : undefined;
    const isFixed = ts.isVariableDeclaration(declaration)
      ? !!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
      : ts.isPropertyDeclaration(declaration) &&
        !!(
          ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly
        ) &&
        !isSetInConstructor(declaration);
    const { initializer } = declaration as ts.VariableDeclaration;
    return isFixed && initializer
      ? fixedFunction(initializer, steps)
      : undefined;
  }

  /** The class that `new` names itself: one kept in a variable, a field or
   * an object can be another later. */
  function ofNew(name: ts.Expression): ts.ClassLikeDeclaration | undefined {
    const declaration = valueOf(
      symbolAt(ts.isPropertyAccessExpression(name) ? name.name : name),
    );
    return declaration && ts.isClassLike(declaration) ? declaration : undefined;
  }

  /** The type declarations that a written type, or one of them, names. */
  function namedIn(type: ts.Node): readonly TypeDeclaration[] {
    const known = named.get(type);
    if (known) return known;
    const found = new Set<TypeDeclaration>();
    const visit = (node: ts.Node): void => {
      // A body writes no type of its class.
      if (ts.isBlock(node)) return;
      const name = ts.isTypeReferenceNode(node)
        ? node.typeName
        : ts.isExpressionWithTypeArguments(node)
          ? node.expression
          : ts.isImportTypeNode(node)
            ? node.qualifier
            : undefined;
      if (name)
        for (const one of declarationsOf(symbolAt(name)))
          if (isTypeDeclaration(one)) found.add(one);
      ts.forEachChild(node, visit);
    };
    visit(type);
    const list = [...found];
    named.set(type, list);
    return list;
  }
  /** What a class declares it is: itself and what it extends. */
  const basesOf = (type: TypeDeclaration): readonly TypeDeclaration[] =>
    ts.isTypeAliasDeclaration(type)
      ? []
      : (type.heritageClauses ?? []).flatMap((clause) =>
          clause.types.flatMap(({ expression }) =>
            declarationsOf(symbolAt(expression)).filter(isTypeDeclaration),
          ),
        );

  /** Whether each of `members` is declared in the type, or in one that `next`
   * leads to from it. */
  function declares(
    type: ts.TypeNode | TypeDeclaration,
    members: readonly ts.Declaration[],
    next: (type: ts.TypeNode | TypeDeclaration) => readonly TypeDeclaration[],
  ): boolean {
    const open = new Set(members);
    const seen = new Set<ts.TypeNode | TypeDeclaration>([type]);
    // What is found on the way is gone through too.
    for (const one of seen) {
      noteRead(one);
      for (const member of open)
        if (ts.findAncestor(member, (node) => node === one))
          open.delete(member);
      if (!open.size) return true;
      for (const more of next(one)) seen.add(more);
    }
    return false;
  }

  /** Whether the compiler's `member` of `receiver` stands by what is written. */
  return (receiver: ts.Expression, member: ts.Symbol): boolean => {
    const origin = ofValue(receiver, 0);
    const members = declarationsOf(member);
    if (!origin || !members.length) return false;
    if (ts.isObjectLiteralExpression(origin))
      return members.every(({ parent }) => parent === origin);
    return ts.isTypeNode(origin)
      ? declares(origin, members, namedIn)
      : declares(origin, members, (type) => basesOf(type as TypeDeclaration));
  };
}
