// SPDX-License-Identifier: MIT
/**
 * The writes to an object's members anywhere in the program, and whose
 * `this` a member's write reaches.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { staticName, writingNodes } from "./object-producers.js";
import {
  addReads,
  collectReads,
  declarationsOf,
  noteRead,
  type Walk,
} from "./receiver-arms-walk.js";

export function memberWriteSteps(w: Walk) {
  const { program, checker, isWrite } = w;

  const fixedReceiverCache = new WeakMap<ts.Node, boolean>();
  /** The reads of each cached answer's computation. */
  const fixedReceiverReads = new WeakMap<ts.Node, Set<ts.SourceFile>>();
  /** Every property write in the program, by property name (lazily). */
  let propertyWrites:
    | Map<string, { target: ts.Node; value: ts.Expression | undefined }[]>
    | undefined;

  /**
   * The values written to the member `declaration` declares, anywhere in
   * the program (`state.h = b`, `this.h = b`): undefined when one is not a
   * plain assignment, or the program is not known.
   */
  function memberWrites(
    declaration:
      | ts.PropertyDeclaration
      | ts.PropertyAssignment
      | ts.ShorthandPropertyAssignment
      | ts.PropertyAccessExpression,
  ): ts.Expression[] | undefined {
    const name = staticName(declaration.name);
    if (name === undefined || !program) return undefined;
    const own = checker.getSymbolAtLocation(declaration.name);
    if (!own) return undefined;
    if (!propertyWrites) {
      const found = new Map<
        string,
        { target: ts.Node; value: ts.Expression | undefined }[]
      >();
      const add = (node: ts.Node): void => {
        if (
          (ts.isPropertyAccessExpression(node) ||
            ts.isElementAccessExpression(node)) &&
          isWrite(node)
        ) {
          const key = ts.isPropertyAccessExpression(node)
            ? node.name.text
            : ts.isStringLiteralLike(node.argumentExpression) ||
                ts.isNumericLiteral(node.argumentExpression)
              ? node.argumentExpression.text
              : undefined;
          const parent = node.parent;
          const value =
            ts.isBinaryExpression(parent) &&
            parent.left === node &&
            (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
              parent.operatorToken.kind ===
                ts.SyntaxKind.QuestionQuestionEqualsToken ||
              parent.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
              parent.operatorToken.kind ===
                ts.SyntaxKind.AmpersandAmpersandEqualsToken)
              ? parent.right
              : undefined;
          // A computed key: kept with its receiver, which decides below
          // whether the member could be the one written.
          const list = found.get(key ?? "\0") ?? [];
          list.push({
            target:
              key === undefined
                ? node.expression
                : ts.isPropertyAccessExpression(node)
                  ? node.name
                  : node.argumentExpression,
            value,
          });
          found.set(key ?? "\0", list);
        }
        // `Object.assign(target, …)` writes any member of its target, as a
        // computed key does (C-41 review 3).
        if (
          ts.isCallExpression(node) &&
          node.arguments.length &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "assign" &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === "Object"
        ) {
          const list = found.get("\0") ?? [];
          list.push({ target: node.arguments[0]!, value: undefined });
          found.set("\0", list);
        }
      };
      // program-reader: receiver-arms (scoped-readers.ts PROGRAM_READERS)
      for (const file of program.getSourceFiles())
        if (!file.isDeclarationFile)
          for (const node of writingNodes(file, isWrite)) add(node);
      propertyWrites = found;
    }
    // The object the member belongs to: a write through any receiver whose
    // type may hold it (an alias with a written type, a parameter it is
    // passed to, `any`, an index signature) may be a write to this member,
    // whatever symbol the checker gives the write (C-41 review 4, deny by
    // default).
    const container = ts.isPropertyAccessExpression(declaration)
      ? checker.getTypeAtLocation(declaration.expression)
      : ts.isClassLike(declaration.parent)
        ? declaration.parent.name
          ? checker.getDeclaredTypeOfSymbol(
              checker.getSymbolAtLocation(declaration.parent.name)!,
            )
          : undefined
        : checker.getTypeAtLocation(declaration.parent);
    // The one object the member belongs to, when it is a fresh one: the
    // literal, or the function or literal an expando's `f` is bound to.
    const ownObject = ts.isPropertyAccessExpression(declaration)
      ? w.onlyOne(w.freshObjects(declaration.expression))
      : ts.isClassLike(declaration.parent)
        ? undefined
        : declaration.parent;
    const mayHold = (receiver: ts.Expression): boolean => {
      // A method's lexical owner identifies its receiver only while the
      // method is called through that owner. A borrowed method can write
      // even to an otherwise contained object.
      const origin = skipParentheses(receiver);
      if (origin.kind === ts.SyntaxKind.ThisKeyword) {
        const owner = thisOwner(origin);
        if (!owner || !hasFixedReceiver(origin, owner)) return true;
        if (ts.isObjectLiteralExpression(owner)) return owner === ownObject;
        if (ts.isClassLike(owner))
          return (
            ts.isClassLike(declaration.parent) &&
            inherits(declaration.parent, owner)
          );
      }
      // An object whose every reference is known (it never escapes) is
      // written only through those references.
      const refs = ownObject && w.references(ownObject);
      if (refs) return refs.has(origin);
      // An instance field of a class whose instances never escape: written
      // only through those instances' references.
      if (
        ts.isPropertyDeclaration(declaration) &&
        ts.isClassLike(declaration.parent) &&
        !ts
          .getModifiers(declaration)
          ?.some((item) => item.kind === ts.SyntaxKind.StaticKeyword)
      ) {
        const instances = w.instanceReferences(declaration.parent);
        if (instances) return instances.has(origin);
      }
      // A name bound to fresh objects (`const state = { … }`, `new C()`,
      // `const test = mk()` where `mk` returns one) holds those only.
      const fresh = w.freshObjects(receiver);
      if (fresh)
        return [...fresh].some(
          (node) =>
            node === ownObject ||
            // An instance of the member's class or a subclass of it.
            (ts.isNewExpression(node) &&
              ts.isClassLike(declaration.parent) &&
              !!container &&
              checker.isTypeAssignableTo(
                checker.getTypeAtLocation(node),
                container,
              )),
        );
      const type = checker.getTypeAtLocation(receiver);
      if (w.open(type)) return true;
      return !container || checker.isTypeAssignableTo(container, type);
    };
    // A write through a computed key, or `Object.assign`, to an object
    // that has this member: by declaration, since an object literal's or a
    // class's property symbol differs from the declaration's own (C-41
    // review 3), or to one that may hold it.
    for (const { target } of propertyWrites.get("\0") ?? []) {
      // A write the program-wide scan found (scoped-readers.ts receiver-arms):
      // read here, with whatever its file says of its target's type.
      noteRead(target);
      const member = checker.getPropertyOfType(
        checker.getApparentType(checker.getTypeAtLocation(target)),
        name,
      );
      if (member === own || declarationsOf(member).includes(declaration))
        return undefined;
      if (ts.isExpression(target) && mayHold(target)) return undefined;
    }
    const values: ts.Expression[] = [];
    for (const { target, value } of propertyWrites.get(name) ?? []) {
      noteRead(target);
      let written = checker.getSymbolAtLocation(target);
      if (written && written.flags & ts.SymbolFlags.Alias)
        written = checker.getAliasedSymbol(written);
      // The same member: its symbol, or (widened, instantiated) one that
      // names this declaration.
      if (written !== own && !declarationsOf(written).includes(declaration)) {
        const access = target.parent;
        if (
          (ts.isPropertyAccessExpression(access) ||
            ts.isElementAccessExpression(access)) &&
          mayHold(access.expression)
        )
          return undefined;
        continue;
      }
      if (!value) return undefined;
      values.push(value);
    }
    return values;
  }

  /** The class or object literal whose member `this` is in, if known. */
  function thisOwner(node: ts.Node): ts.Node | undefined {
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isArrowFunction(at)) continue;
      if (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at)) {
        // A method written as a function value of a literal property.
        const holder = at.parent;
        return ts.isPropertyAssignment(holder) &&
          ts.isObjectLiteralExpression(holder.parent)
          ? holder.parent
          : undefined;
      }
      if (
        ts.isMethodDeclaration(at) ||
        ts.isGetAccessorDeclaration(at) ||
        ts.isSetAccessorDeclaration(at) ||
        ts.isConstructorDeclaration(at) ||
        ts.isPropertyDeclaration(at) ||
        ts.isClassStaticBlockDeclaration(at)
      ) {
        const owner = at.parent;
        // A static member's `this` is the class itself: not followed.
        if (
          ts.isClassLike(owner) &&
          (ts.isClassStaticBlockDeclaration(at) ||
            ts.getCombinedModifierFlags(at) & ts.ModifierFlags.Static)
        )
          return undefined;
        return owner;
      }
      if (ts.isSourceFile(at) || ts.isModuleBlock(at)) return undefined;
    }
    return undefined;
  }

  /** Whether a method or accessor can only receive its own object. */
  function hasFixedReceiver(receiver: ts.Expression, owner: ts.Node): boolean {
    const member = ts.findAncestor(
      receiver.parent,
      (node) =>
        (!ts.isArrowFunction(node) && ts.isFunctionLike(node)) ||
        ts.isPropertyDeclaration(node) ||
        ts.isClassStaticBlockDeclaration(node),
    );
    if (
      !member ||
      !(
        ts.isMethodDeclaration(member) ||
        ts.isFunctionExpression(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)
      )
    )
      return true;
    noteRead(member);
    noteRead(owner);
    const cached = fixedReceiverCache.get(member);
    if (cached !== undefined) {
      addReads(fixedReceiverReads.get(member));
      return cached;
    }
    const { value: fixed, reads } = collectReads(() =>
      fixedReceiver(member, owner),
    );
    fixedReceiverCache.set(member, fixed);
    fixedReceiverReads.set(member, reads);
    return fixed;
  }
  function fixedReceiver(
    member:
      | ts.MethodDeclaration
      | ts.FunctionExpression
      | ts.GetAccessorDeclaration
      | ts.SetAccessorDeclaration,
    owner: ts.Node,
  ): boolean {
    const refs = ts.isClassLike(owner)
      ? w.instanceReferences(owner)
      : w.references(owner);
    const name =
      ts.isFunctionExpression(member) && ts.isPropertyAssignment(member.parent)
        ? staticName(member.parent.name)
        : !ts.isFunctionExpression(member)
          ? staticName(member.name)
          : undefined;
    const classUses = ts.isClassDeclaration(owner)
      ? w.nameReferences(owner)
      : undefined;
    const canBorrowThroughClass =
      classUses &&
      [...classUses].some((ref) => {
        const use = outerOf(ref);
        const parent = use.parent;
        return (
          (ts.isPropertyAccessExpression(parent) &&
            parent.expression === use &&
            parent.name.text === "prototype") ||
          (ts.isElementAccessExpression(parent) && parent.expression === use) ||
          (ts.isExpressionWithTypeArguments(parent) &&
            ts.isHeritageClause(parent.parent) &&
            parent.parent.token === ts.SyntaxKind.ExtendsKeyword)
        );
      });
    const accessor =
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member);
    const fixed =
      !!refs &&
      name !== undefined &&
      !canBorrowThroughClass &&
      (accessor ||
        [...refs].every((ref) => {
          const use = outerOf(ref);
          const access = use.parent;
          let key: string;
          if (
            ts.isPropertyAccessExpression(access) &&
            access.expression === use
          )
            key = access.name.text;
          else if (
            ts.isElementAccessExpression(access) &&
            access.expression === use
          ) {
            if (!ts.isStringLiteralLike(access.argumentExpression))
              return false;
            key = access.argumentExpression.text;
          } else
            return !(
              ts.isSpreadAssignment(access) ||
              ts.isSpreadElement(access) ||
              (ts.isVariableDeclaration(access) &&
                ts.isObjectBindingPattern(access.name))
            );
          if (key !== name || isWrite(access)) return true;
          const callee = outerOf(access);
          return (
            ts.isCallExpression(callee.parent) &&
            callee.parent.expression === callee
          );
        }));
    return fixed;
  }

  /** The class declarations named by an extends clause, if provable. */
  function baseClasses(cls: ts.ClassLikeDeclaration) {
    const clause = cls.heritageClauses?.find(
      (item) => item.token === ts.SyntaxKind.ExtendsKeyword,
    );
    const expression = clause?.types[0]?.expression;
    if (!expression) return [];
    let symbol = checker.getSymbolAtLocation(expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declarations = declarationsOf(symbol).filter(ts.isClassLike);
    return declarations?.length ? declarations : undefined;
  }

  /** Whether the class `derived` is `base` or extends it (through any chain). */
  function inherits(derived: ts.ClassLikeDeclaration, base: ts.Node): boolean {
    const seen = new Set<ts.Node>();
    const visit = (node: ts.ClassLikeDeclaration): boolean => {
      if (node === base) return true;
      if (seen.has(node)) return false;
      seen.add(node);
      // An unproven base, such as a mixin call, may be the one sought.
      return baseClasses(node)?.some(visit) ?? true;
    };
    return visit(derived);
  }

  /** `expression` without parentheses, assertions and `!`. */
  function skipParentheses(expression: ts.Expression): ts.Expression {
    let value = expression;
    while (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isSatisfiesExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isTypeAssertionExpression(value)
    )
      value = value.expression;
    return value;
  }

  /** The outermost expression that is `node` through parentheses and assertions. */
  function outerOf(node: ts.Node): ts.Node {
    let at = node;
    while (
      ts.isParenthesizedExpression(at.parent) ||
      ts.isAsExpression(at.parent) ||
      ts.isSatisfiesExpression(at.parent) ||
      ts.isNonNullExpression(at.parent) ||
      ts.isTypeAssertionExpression(at.parent)
    )
      at = at.parent;
    return at;
  }

  return { memberWrites, thisOwner, outerOf, skipParentheses, baseClasses };
}
