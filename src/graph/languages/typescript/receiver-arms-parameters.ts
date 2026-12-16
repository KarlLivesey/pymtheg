// SPDX-License-Identifier: MIT
/**
 * The arms of a parameter: the arguments of its known call sites, a
 * callback's element, or its contextual type.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { identifiersNamed } from "./identifier-index.js";
import { staticName } from "./object-producers.js";
import { callbackArgument } from "./receiver-arms-callback.js";
import {
  type Arms,
  type DeclarationArms,
  ELEMENT_CALLBACKS,
  NO_ARMS,
  noteRead,
  signatureDeclaration,
  type Walk,
  WRITTEN,
} from "./receiver-arms-walk.js";

/** An explicit `this` is absent from both call arguments and signature parameters. */
function argumentIndex(declaration: ts.ParameterDeclaration): number {
  const { parameters } = declaration.parent;
  const first = parameters[0]?.name;
  const explicitThis = first && ts.isIdentifier(first) && first.text === "this";
  return parameters.indexOf(declaration) - (explicitThis ? 1 : 0);
}

export function parameterSteps(w: Walk) {
  const { typeAt, checker, merge } = w;

  function parameter(declaration: ts.ParameterDeclaration): DeclarationArms {
    if (declaration.dotDotDotToken) return WRITTEN;
    // A parameter typed `any` (written or not) is what its calls pass in.
    if (
      typeAt(declaration.name).flags & ts.TypeFlags.Any &&
      (!declaration.type ||
        declaration.type.kind === ts.SyntaxKind.AnyKeyword) &&
      ts.isFunctionDeclaration(declaration.parent)
    )
      // Calls it cannot enumerate leave the checker's type, as before.
      return w.withRewrites(
        declaration,
        () => callSiteArms(declaration) ?? WRITTEN,
      );
    if (declaration.type) return WRITTEN;
    return w.withRewrites(declaration, () => parameterValue(declaration));
  }

  function parameterValue(
    declaration: ts.ParameterDeclaration,
  ): DeclarationArms {
    const fn = declaration.parent;
    const contextual =
      ts.isFunctionExpression(fn) ||
      ts.isArrowFunction(fn) ||
      (ts.isMethodDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent));
    if (!contextual) {
      if (!declaration.initializer) return WRITTEN;
      // A default is one producer; every call site's argument is another.
      return callSiteArms(declaration);
    }
    const index = argumentIndex(declaration);
    const own = index === 0 ? callbackElement(declaration) : null;
    if (own !== null) return own;
    if (typeAt(declaration.name).flags & ts.TypeFlags.Any) {
      const supplied = callbackArgument(w, declaration);
      if (supplied) return supplied;
    }
    if (contextOf(fn) || agreedCallbackParameter(declaration, index))
      return WRITTEN;
    // Typed by a generic call whose instantiation the walk cannot prove
    // unreduced: the parameter keeps its type as the signature declares it.
    const declared = contextualDeclared(fn, index);
    return declared
      ? [{ type: typeAt(declaration.name), generic: declared }]
      : undefined;
  }

  /** Every callee arm writes the same type for this direct callback parameter. */
  function agreedCallbackParameter(
    declaration: ts.ParameterDeclaration,
    index: number,
  ): boolean {
    const fn = declaration.parent;
    const argument = w.outerOf(fn);
    const call = argument.parent;
    if (!ts.isCallExpression(call)) return false;
    const position = call.arguments.indexOf(argument as ts.Expression);
    if (position < 0 || call.arguments.some(ts.isSpreadElement)) return false;
    const callees = w.arms(call.expression);
    if (!callees || callees.length < 2) return false;
    const expected = typeAt(declaration.name);
    return callees.every((arm) => {
      if (arm.generic || arm.type.isUnionOrIntersection()) return false;
      const signatures = arm.type.getCallSignatures();
      if (signatures.length !== 1) return false;
      const signature = signatures[0]!;
      const parameter = signature.parameters[position];
      if (!parameter || signature.getTypeParameters()?.length) return false;
      const written = parameter.valueDeclaration;
      noteRead(written);
      if (
        !written ||
        !ts.isParameter(written) ||
        !written.type ||
        written.dotDotDotToken
      )
        return false;
      const callback = checker.getTypeOfSymbol(parameter);
      if (callback.isUnionOrIntersection()) return false;
      const callbacks = callback.getCallSignatures();
      if (callbacks.length !== 1 || callbacks[0]!.getTypeParameters()?.length)
        return false;
      const own = callbacks[0]!.parameters[index];
      const binding = own?.valueDeclaration;
      noteRead(binding);
      return (
        !!own &&
        !!binding &&
        ts.isParameter(binding) &&
        !!binding.type &&
        !binding.dotDotDotToken &&
        checker.getTypeOfSymbol(own) === expected
      );
    });
  }

  /**
   * The values a defaulted or `any` parameter of a plain, unexported
   * function can hold: its default where a call omits it, and each call's
   * argument (with no default, an omitted or `any` argument is unknown). A
   * method, a constructor, an exported function or one used other than by
   * direct calls in its file has call sites the walk cannot enumerate:
   * unresolved (C-41 review 2).
   */
  function callSiteArms(declaration: ts.ParameterDeclaration): Arms {
    const fn = declaration.parent;
    if (
      !ts.isFunctionDeclaration(fn) ||
      !fn.name ||
      ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Export
    )
      return undefined;
    const index = argumentIndex(declaration);
    if (index < 0) return undefined;
    const own = checker.getSymbolAtLocation(fn.name);
    if (!own) return undefined;
    // Its call sites in its own file (scanned by name below).
    noteRead(fn);
    const file = fn.getSourceFile();
    const values: ts.Expression[] = [];
    let omitted = false;
    let escapes = false;
    // The uses of its name, in file order (identifier-index.ts).
    for (const node of identifiersNamed(file, [fn.name.text])) {
      if (escapes) break;
      if (node === fn.name) continue;
      // Every reference counts, through `export { f }` and `{ f }` too; one
      // the checker cannot place is taken as an escape (C-41 review 3).
      const parent = node.parent;
      let symbol = ts.isExportSpecifier(parent)
        ? checker.getExportSpecifierLocalTargetSymbol(parent)
        : ts.isShorthandPropertyAssignment(parent) && parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(parent)
          : checker.getSymbolAtLocation(node);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      if (!symbol) {
        escapes = true;
        continue;
      }
      if (symbol !== own) continue;
      const call = node.parent;
      if (
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments.some(ts.isSpreadElement)
      ) {
        escapes = true;
        continue;
      }
      const argument = call.arguments[index];
      if (!argument) omitted = true;
      else {
        values.push(argument);
        // `f(undefined)`, or an argument that may be undefined: the
        // default applies there too (C-41 review 4).
        const type = checker.getTypeAtLocation(argument);
        if (
          (type.isUnion() ? type.types : [type]).some(
            (part) =>
              !!(
                part.flags &
                (ts.TypeFlags.Undefined |
                  ts.TypeFlags.Void |
                  ts.TypeFlags.Any |
                  ts.TypeFlags.Unknown)
              ),
          )
        )
          omitted = true;
      }
    }
    // `export { f }` or `export default f` are references too.
    if (escapes) return undefined;
    if (omitted || !values.length) {
      if (!declaration.initializer) return undefined;
      values.push(declaration.initializer);
    }
    // Arguments that are only `undefined` add no producer of their own.
    return merge(
      values.map((value) => {
        const type = checker.getTypeAtLocation(value);
        return type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)
          ? NO_ARMS
          : w.arms(value);
      }),
    );
  }

  /**
   * The element arms for the first parameter of an array method's callback
   * (`list.forEach((item) => …)`), or null when it is not one.
   */
  function callbackElement(declaration: ts.ParameterDeclaration): Arms | null {
    const fn = declaration.parent;
    let at: ts.Node = fn;
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
    const call = at.parent;
    if (
      !ts.isCallExpression(call) ||
      call.arguments[0] !== at ||
      !ts.isPropertyAccessExpression(call.expression) ||
      !ELEMENT_CALLBACKS.has(call.expression.name.text)
    )
      return null;
    const receiver = call.expression.expression;
    const owner = checker.getTypeAtLocation(receiver);
    if (!checker.isArrayLikeType(owner)) return null;
    return w.element(w.arms(receiver), undefined, declaration.name, receiver);
  }

  /**
   * Whether the function or object literal `node` gets its contextual type
   * from a written type or from a call whose instantiation the walk accepts.
   */
  function contextOf(node: ts.Node): boolean {
    let at = node;
    while (
      ts.isParenthesizedExpression(at.parent) ||
      ts.isSatisfiesExpression(at.parent)
    )
      at = at.parent;
    const parent = at.parent;
    if (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent))
      return true;
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(at as ts.Expression)
    )
      return w.callAccepted(parent);
    if (
      (ts.isVariableDeclaration(parent) ||
        ts.isPropertyDeclaration(parent) ||
        ts.isParameter(parent)) &&
      parent.initializer === at
    )
      return !!parent.type;
    if (ts.isPropertyAssignment(parent) && parent.initializer === at)
      return contextOf(parent.parent);
    if (ts.isMethodDeclaration(at) && ts.isObjectLiteralExpression(parent))
      return contextOf(parent);
    if (ts.isShorthandPropertyAssignment(parent)) return false;
    if (ts.isArrayLiteralExpression(parent)) return contextOf(parent);
    if (ts.isJsxExpression(parent) || ts.isJsxAttribute(parent)) return true;
    if (
      ts.isBinaryExpression(parent) &&
      parent.right === at &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      return true;
    if (ts.isReturnStatement(parent)) {
      const owner = ts.findAncestor(parent, ts.isFunctionLike);
      return !!owner?.type;
    }
    if (ts.isArrowFunction(parent) && parent.body === at) return !!parent.type;
    return false;
  }

  /**
   * The declared type of parameter `index` of the function `fn`, from the
   * uninstantiated signature of the call it is passed to: through object
   * literal properties (`{ middleware: (gDM) => … }`) and returned
   * functions (`() => (next) => …`) on the way.
   */
  function contextualDeclared(
    fn: ts.SignatureDeclaration,
    index: number,
  ): ts.Type | undefined {
    if (index < 0) return undefined;
    const path: (string | null)[] = [];
    let at: ts.Node = fn;
    for (let step = 0; step < 16; step++) {
      while (
        ts.isParenthesizedExpression(at.parent) ||
        ts.isSatisfiesExpression(at.parent)
      )
        at = at.parent;
      const parent = at.parent;
      if (ts.isPropertyAssignment(parent) && parent.initializer === at) {
        const key = staticName(parent.name);
        if (key === undefined) return undefined;
        path.unshift(key);
        at = parent.parent;
        continue;
      }
      if (ts.isMethodDeclaration(at) && ts.isObjectLiteralExpression(parent)) {
        const key = staticName(at.name);
        if (key === undefined) return undefined;
        path.unshift(key);
        at = parent;
        continue;
      }
      // Returned by a function: `null` marks the step through its return.
      if (ts.isArrowFunction(parent) && parent.body === at) {
        path.unshift(null);
        at = parent;
        continue;
      }
      if (ts.isReturnStatement(parent)) {
        const owner = ts.findAncestor(parent, ts.isFunctionLike);
        if (
          !owner ||
          !(ts.isFunctionExpression(owner) || ts.isArrowFunction(owner))
        )
          return undefined;
        path.unshift(null);
        at = owner;
        continue;
      }
      if (
        !(ts.isCallExpression(parent) || ts.isNewExpression(parent)) ||
        !parent.arguments?.includes(at as ts.Expression)
      )
        return undefined;
      const callee = w.arms(parent.expression);
      if (!callee || callee.length > 1) return undefined;
      const declaration = signatureDeclaration(
        checker.getResolvedSignature(parent),
      );
      if (!declaration || ts.isJSDocSignature(declaration)) return undefined;
      const signature = checker.getSignatureFromDeclaration(declaration);
      if (!signature?.parameters.length) return undefined;
      const position = parent.arguments.indexOf(at as ts.Expression);
      const last = signature.parameters.length - 1;
      const parameter = signature.parameters[Math.min(position, last)]!;
      let type: ts.Type | undefined = checker.getTypeOfSymbol(parameter);
      const binding = parameter.valueDeclaration;
      if (binding && ts.isParameter(binding) && binding.dotDotDotToken) {
        // A rest parameter describes the whole tail. Only follow the
        // callback at a known position in its declared array or tuple.
        noteRead(binding);
        if (parent.arguments.some(ts.isSpreadElement)) return undefined;
        if (checker.isTupleType(type)) {
          const tuple = type as ts.TupleTypeReference;
          if (tuple.target.hasRestElement) return undefined;
          type = checker.getTypeArguments(tuple)[position - last];
        } else if (checker.isArrayType(type)) {
          type = type.getNumberIndexType();
        } else return undefined;
        if (!type) return undefined;
      }
      for (const key of path) {
        const plain = checker.getNonNullableType(type);
        if (key === null) {
          const signatures = checker.getSignaturesOfType(
            plain,
            ts.SignatureKind.Call,
          );
          if (signatures.length !== 1) return undefined;
          type = signatures[0]!.getReturnType();
        } else {
          const member = checker.getPropertyOfType(
            checker.getApparentType(plain),
            key,
          );
          if (!member) return undefined;
          type = checker.getTypeOfSymbol(member);
        }
      }
      const signatures = checker.getSignaturesOfType(
        checker.getNonNullableType(type),
        ts.SignatureKind.Call,
      );
      if (signatures.length !== 1) return undefined;
      const own = signatures[0]!.parameters[index];
      return own && checker.getTypeOfSymbol(own);
    }
    return undefined;
  }

  return { parameter };
}
