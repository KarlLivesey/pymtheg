// SPDX-License-Identifier: MIT
/**
 * Every expression that can reach a class's instances, and the fresh objects
 * a value can be.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import {
  hasBody,
  noteRead,
  readsUnder,
  type Walk,
} from "./receiver-arms-walk.js";

export function instanceSteps(w: Walk) {
  const { checker } = w;

  /** Known references of a class's instances (see instanceReferences). */
  const instanceCache = new WeakMap<ts.Node, Set<ts.Node> | null>();
  /** The files each cached answer read (receiver-arms-walk.ts readsUnder). */
  const instanceReads = new WeakMap<object, Set<ts.SourceFile>>();

  /**
   * Every expression that evaluates to an instance of the class `cls` (or
   * of a subclass), when all of them are known and each only reaches into
   * it: its `new` expressions, each contained (see references), and
   * `this` in its members. Undefined when an instance may escape, or the
   * class itself is used as a value other than to construct, extend, test
   * with `instanceof` or reach a static member (it could be constructed
   * where the walk does not look). C-41 review 4: a write through `any`
   * elsewhere cannot reach such a class's instances.
   */
  function instanceReferences(
    cls: ts.ClassLikeDeclaration,
    depth = 0,
  ): Set<ts.Node> | undefined {
    return readsUnder(instanceReads, cls, () => {
      noteRead(cls);
      return instancesRun(cls, depth);
    });
  }
  function instancesRun(
    cls: ts.ClassLikeDeclaration,
    depth: number,
  ): Set<ts.Node> | undefined {
    const known = instanceCache.get(cls);
    if (known !== undefined) return known ?? undefined;
    instanceCache.set(cls, null);
    const found = depth > 4 ? undefined : computeInstances(cls, depth);
    instanceCache.set(cls, found ?? null);
    return found;
  }

  function computeInstances(
    cls: ts.ClassLikeDeclaration,
    depth: number,
  ): Set<ts.Node> | undefined {
    if (!ts.isClassDeclaration(cls) || !cls.name) return undefined;
    const uses = w.nameReferences(cls);
    if (!uses) return undefined;
    const found = new Set<ts.Node>();
    for (const use of uses) {
      const at = w.outerOf(use);
      const parent = at.parent;
      if (ts.isNewExpression(parent) && parent.expression === at) {
        // Used in place (`new K().field`), or held by a contained name.
        if (memberUse(parent)) {
          found.add(parent);
          continue;
        }
        const refs = w.references(parent, depth + 1);
        if (!refs) return undefined;
        for (const ref of refs) found.add(ref);
        continue;
      }
      if (
        ts.isExpressionWithTypeArguments(parent) &&
        ts.isHeritageClause(parent.parent)
      ) {
        if (parent.parent.token === ts.SyntaxKind.ImplementsKeyword) continue;
        const sub = parent.parent.parent;
        if (!ts.isClassLike(sub)) return undefined;
        const refs = instanceReferences(sub, depth + 1);
        if (!refs) return undefined;
        for (const ref of refs) found.add(ref);
        continue;
      }
      // A type, a static member, an `instanceof` test.
      if (
        ts.isTypeReferenceNode(parent) ||
        ts.isTypeQueryNode(parent) ||
        ts.isQualifiedName(parent) ||
        ts.isExpressionWithTypeArguments(parent) ||
        (ts.isPropertyAccessExpression(parent) && parent.expression === at) ||
        (ts.isBinaryExpression(parent) &&
          parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
          parent.right === at)
      )
        continue;
      return undefined;
    }
    // Inherited members can expose the same receiver as its own members.
    const classes = new Set<ts.ClassLikeDeclaration>([cls]);
    for (const owner of classes) {
      // Its members' bodies are scanned for `this` below.
      noteRead(owner);
      if (
        owner.getSourceFile().isDeclarationFile ||
        ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Ambient
      )
        return undefined;
      const bases = w.baseClasses(owner);
      if (!bases) return undefined;
      for (const base of bases) classes.add(base);
      if (
        owner.members.some((member) => {
          if (ts.isConstructorDeclaration(member))
            return member.parameters.some(
              (parameter) =>
                ts.isParameterPropertyDeclaration(parameter, member) &&
                w.callableTypeMayExposeReceiver(
                  checker.getTypeAtLocation(parameter),
                ),
            );
          return (
            ts.isPropertyDeclaration(member) &&
            !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) &&
            member.initializer !== undefined &&
            w.callableValueMayExposeReceiver(member.initializer)
          );
        })
      )
        return undefined;
      let escapes = false;
      const visit = (child: ts.Node): void => {
        if (escapes) return;
        if (
          child.kind === ts.SyntaxKind.ThisKeyword &&
          w.thisOwner(child) === owner
        ) {
          if (!memberUse(child) || w.assignedMethodMayExposeReceiver(child))
            escapes = true;
          else found.add(child);
        }
        ts.forEachChild(child, visit);
      };
      visit(owner);
      if (escapes) return undefined;
    }
    return found;
  }

  /** Whether `ref` (an expression that is the object) only reaches into it. */
  function memberUse(ref: ts.Node): boolean {
    const use = w.outerOf(ref);
    const parent = use.parent;
    if (
      (ts.isPropertyAccessExpression(parent) ||
        ts.isElementAccessExpression(parent)) &&
      parent.expression === use
    )
      return true;
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.expression === use
    )
      return true;
    if (ts.isTypeQueryNode(parent) || ts.isTypeOfExpression(parent))
      return true;
    if (ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent))
      return true;
    if (ts.isVoidExpression(parent)) return true;
    // `const { h } = state`: reads of its members.
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === use &&
      ts.isObjectBindingPattern(parent.name)
    )
      return true;
    return false;
  }

  /**
   * The fresh objects `value` can be, each named by the expression that
   * creates it (an object literal, `new`, a function or class): through
   * `const` names, function and class declarations, and calls to a local
   * function every `return` of which is one. Undefined when it may be
   * anything else. Bounded: a deeper chain is not followed.
   */
  function freshObjects(
    value: ts.Expression,
    depth = 0,
  ): ReadonlySet<ts.Node> | undefined {
    if (depth > 8) return undefined;
    while (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isSatisfiesExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isTypeAssertionExpression(value)
    )
      value = value.expression;
    if (
      ts.isObjectLiteralExpression(value) ||
      ts.isNewExpression(value) ||
      ts.isFunctionExpression(value) ||
      ts.isArrowFunction(value) ||
      ts.isClassExpression(value)
    )
      return new Set([value]);
    if (ts.isIdentifier(value)) {
      let symbol = checker.getSymbolAtLocation(value);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol?.valueDeclaration;
      noteRead(declaration);
      if (!declaration) return undefined;
      if (
        ts.isFunctionDeclaration(declaration) ||
        ts.isClassDeclaration(declaration)
      )
        return new Set([declaration]);
      if (
        !ts.isVariableDeclaration(declaration) ||
        !declaration.initializer ||
        !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
      )
        return undefined;
      return freshObjects(declaration.initializer, depth + 1);
    }
    if (ts.isCallExpression(value) && ts.isIdentifier(value.expression)) {
      const callee = onlyOne(freshObjects(value.expression, depth + 1));
      if (!callee || !hasBody(callee)) return undefined;
      const outs = w.returnExpressions(callee);
      if (!outs?.length) return undefined;
      const all = new Set<ts.Node>();
      for (const out of outs) {
        const each = freshObjects(out, depth + 1);
        if (!each) return undefined;
        for (const node of each) all.add(node);
      }
      return all;
    }
    return undefined;
  }

  /** The one member of `set`, if it has exactly one. */
  function onlyOne(set: ReadonlySet<ts.Node> | undefined): ts.Node | undefined {
    return set?.size === 1 ? [...set][0] : undefined;
  }

  return { onlyOne, freshObjects, instanceReferences, memberUse };
}
