// SPDX-License-Identifier: MIT
import ts from "typescript";
import {
  LEXICAL,
  NAMES,
  type Name,
  WRAPPER_PARAMS,
  bindingNames,
  listOf,
  type Scope,
} from "./rename-scope.js";

const isName = (value: string): value is Name =>
  (NAMES as readonly string[]).includes(value);

/** Collect module names in source order. A later write, direct eval or with
 * can affect an earlier use, so classify only after the scan finishes. */
export function scanModuleNames(scope: Scope) {
  const names: { node: ts.Identifier; name: Name }[] = [];
  const reassigned = new Set<string>();
  const checkWrite = scope.esm ? undefined : wrapperWrites(scope, reassigned);
  const directEvals: ts.CallExpression[] = [];
  const withs: ts.WithStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isName(node.text))
      names.push({ node, name: node.text });
    if (ts.isCallExpression(node)) {
      let callee: ts.Expression = node.expression;
      while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
      // `eval(...)` and `(eval)(...)` are direct; `(0, eval)(...)`,
      // `globalThis.eval(...)` and `new Function(...)` run in global scope.
      if (ts.isIdentifier(callee) && callee.text === "eval")
        directEvals.push(node);
    }
    if (ts.isWithStatement(node)) withs.push(node);
    checkWrite?.(node);
    ts.forEachChild(node, visit);
  };
  visit(scope.file);
  return { names, directEvals, withs, reassigned };
}

/** A target of assignment, update or deletion (including destructuring). */
export const isWriteTarget = (node: ts.Node): boolean => {
  let current = node;
  for (
    let parent = current.parent;
    parent;
    current = parent, parent = parent.parent
  ) {
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      return parent.left === current;
    if (
      (ts.isPrefixUnaryExpression(parent) ||
        ts.isPostfixUnaryExpression(parent)) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken)
    )
      return true;
    if (ts.isDeleteExpression(parent)) return true;
    if (
      (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) &&
      parent.initializer === current
    )
      return true;
    // Only literal/pattern containers can carry a target further up.
    if (
      !ts.isArrayLiteralExpression(parent) &&
      !ts.isObjectLiteralExpression(parent) &&
      !ts.isPropertyAssignment(parent) &&
      !ts.isShorthandPropertyAssignment(parent) &&
      !ts.isSpreadElement(parent) &&
      !ts.isSpreadAssignment(parent) &&
      !ts.isParenthesizedExpression(parent)
    )
      return false;
  }
  return false;
};

/** Record possible writes to CommonJS wrapper parameters at each node. */
function wrapperWrites(scope: Scope, reassigned: Set<string>) {
  const { file, isStrict, resolve, varScopeOf } = scope;
  // ----- `arguments` -----
  /** Whether an `arguments` occurrence denotes the CommonJS wrapper's own. */
  const wrapperArguments = (id: ts.Identifier): boolean => {
    if (ts.isPropertyAccessExpression(id.parent) && id.parent.name === id)
      return false;
    // A `var arguments` in the wrapper's own var scope does not replace the
    // mapped arguments object (sloppy code); any other binding of that name
    // (let/const/class/function/parameter/catch/import, or a var of a nested
    // function) is a different binding.
    const declared = resolve(id, "arguments").declaration;
    if (
      declared &&
      !(
        (ts.isVariableDeclaration(declared) || ts.isBindingElement(declared)) &&
        !((listOf(declared)?.flags ?? LEXICAL) & LEXICAL) &&
        varScopeOf(declared) === file
      )
    )
      return false;
    // Arrow functions inherit `arguments`; any other function has its own.
    // A computed name or decorator of a method is evaluated outside it.
    let child: ts.Node = id;
    for (let node = id.parent; node; child = node, node = node.parent) {
      if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) {
        const outside =
          ("name" in node && node.name === child) || ts.isDecorator(child);
        if (!outside) return false;
      }
      if (ts.isClassStaticBlockDeclaration(node)) return false;
      if (ts.isSourceFile(node)) return true;
    }
    return false;
  };
  /**
   * The only harmless uses of the wrapper's `arguments`:
   * - `arguments.length` read;
   * - `arguments[i]` read with a numeric-literal index 0-4 (the wrapper's
   *   own mapped data properties, so no inherited getter runs), when the
   *   value is not called (directly, optionally or as a tag) or constructed:
   *   a called value runs with `this` = the arguments object;
   * - a spread into an array literal (`[...x]`): it iterates through the
   *   object's own `Symbol.iterator`, the built-in `Array.prototype.values`
   *   captured at creation, which reads only those same own indexes.
   *   Replacing `Array.prototype[Symbol.iterator]`, `values`,
   *   `Object.prototype[Symbol.iterator]` or the array iterator's `next`
   *   never hands the object out (`caller.arguments` is an unmapped copy).
   * Anything else counts as passing it on, including any call that
   * receives it (`Array.from(x)`, `f(...x)`). Verified in Node.
   */
  const harmlessRead = (id: ts.Identifier): boolean => {
    const parent = id.parent;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === id &&
      parent.name.text === "length"
    )
      return !isWriteTarget(parent);
    if (ts.isElementAccessExpression(parent) && parent.expression === id) {
      const index = parent.argumentExpression;
      if (!ts.isNumericLiteral(index) || !/^[0-4]$/.test(index.text))
        return false;
      if (isWriteTarget(parent)) return false;
      let value: ts.Node = parent;
      while (
        ts.isParenthesizedExpression(value.parent) ||
        ts.isNonNullExpression(value.parent)
      )
        value = value.parent;
      const user = value.parent;
      return !(
        ((ts.isCallExpression(user) || ts.isNewExpression(user)) &&
          user.expression === value) ||
        (ts.isTaggedTemplateExpression(user) && user.tag === value)
      );
    }
    return (
      ts.isSpreadElement(parent) &&
      ts.isArrayLiteralExpression(parent.parent) &&
      !isWriteTarget(parent)
    );
  };

  // ----- reassignment of the CommonJS wrapper's parameters -----
  const mark = (target: ts.Node): void => {
    if (ts.isIdentifier(target)) {
      if (
        WRAPPER_PARAMS.has(target.text) &&
        resolve(target, target.text).wrapper
      )
        reassigned.add(target.text);
    } else if (ts.isParenthesizedExpression(target)) mark(target.expression);
    else if (ts.isArrayLiteralExpression(target)) target.elements.forEach(mark);
    else if (ts.isObjectLiteralExpression(target))
      for (const property of target.properties) {
        if (ts.isPropertyAssignment(property)) mark(property.initializer);
        else if (ts.isShorthandPropertyAssignment(property))
          mark(property.name);
        else if (ts.isSpreadAssignment(property)) mark(property.expression);
      }
    else if (ts.isSpreadElement(target)) mark(target.expression);
    else if (
      ts.isBinaryExpression(target) &&
      target.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      mark(target.left);
  };
  return (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      mark(node.left);
    else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      mark(node.operand);
    else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    )
      mark(node.initializer);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isVariableDeclarationList(node.parent)
    ) {
      const list = node.parent;
      const loop =
        ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent);
      if (!(list.flags & LEXICAL) && (node.initializer || loop))
        for (const id of bindingNames(node.name))
          if (WRAPPER_PARAMS.has(id.text) && resolve(id, id.text).wrapper)
            reassigned.add(id.text);
    }
    // Sloppy wrapper code: its `arguments` object is mapped to the
    // parameters, so anything but a plain read can replace `require`.
    if (
      ts.isIdentifier(node) &&
      node.text === "arguments" &&
      !isStrict(file) &&
      wrapperArguments(node) &&
      !harmlessRead(node)
    )
      for (const name of WRAPPER_PARAMS) reassigned.add(name);
  };
}
