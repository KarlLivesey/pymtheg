// SPDX-License-Identifier: MIT
/** The argument supplied to an inline arrow by a project helper. */
import ts from "typescript";
import { identifiersNamed } from "./identifier-index.js";
import { type Arms, declarationsOf, type Walk } from "./receiver-arms-walk.js";

/** A direct module binding, possibly imported. Function and class names
 * are live bindings, so a write anywhere in their module rules them out. */
function stableDeclaration(w: Walk, name: ts.Expression) {
  if (!ts.isIdentifier(name)) return undefined;
  let symbol = w.checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    if (
      !symbol.declarations?.every(
        (d) => ts.isImportSpecifier(d) || ts.isImportClause(d),
      )
    )
      return undefined;
    symbol = w.checker.getAliasedSymbol(symbol);
  }
  const declarations = declarationsOf(symbol);
  const [own] = declarations;
  if (
    declarations.length !== 1 ||
    !own ||
    !(ts.isFunctionDeclaration(own) || ts.isClassDeclaration(own)) ||
    !own.name ||
    !ts.isSourceFile(own.parent) ||
    !ts.isExternalModule(own.parent)
  )
    return undefined;
  if (
    ts.isClassDeclaration(own) &&
    (own.heritageClauses ||
      ts.getDecorators(own)?.length ||
      ts.getCombinedModifierFlags(own) & ts.ModifierFlags.Export)
  )
    return undefined;
  for (const node of identifiersNamed(own.parent, [own.name.text, "eval"])) {
    if (node.text === "eval" || w.isWrite(node)) return undefined;
    // An alias or prototype access could change the instance's methods.
    if (
      ts.isClassDeclaration(own) &&
      node !== own.name &&
      !(ts.isNewExpression(node.parent) && node.parent.expression === node)
    )
      return undefined;
  }
  return own;
}

/** Check even shorthand references and nested closures. An opaque use of
 * arguments can reach the callback without mentioning its name. */
function onlyUses(
  scope: ts.Node,
  name: ts.Identifier,
  accept: (use: ts.Identifier) => boolean,
): boolean {
  function unsafe(node: ts.Node): boolean {
    if (ts.isIdentifier(node))
      return (
        node.text === "eval" ||
        node.text === "arguments" ||
        (node !== name && node.text === name.text && !accept(node))
      );
    return !!ts.forEachChild(node, unsafe);
  }
  return !unsafe(scope);
}

/** A constructor can return another object. Methods can also replace
 * one another, either directly or by handing the receiver to a writer. */
function preservesMethods(
  w: Walk,
  members: readonly (ts.ClassElement | ts.ObjectLiteralElementLike)[],
  called: ReadonlySet<string>,
): boolean {
  const methods = new Set<string>();
  for (const member of members) {
    if (ts.isConstructorDeclaration(member)) continue;
    if (
      !ts.isMethodDeclaration(member) ||
      !ts.isIdentifier(member.name) ||
      ts.getDecorators(member)?.length ||
      methods.has(member.name.text)
    )
      return false;
    methods.add(member.name.text);
  }
  for (const name of called) if (!methods.has(name)) return false;
  return members.every((member) => {
    function unsafe(node: ts.Node): boolean {
      if (
        ts.isReturnStatement(node) &&
        node.expression &&
        ts.isConstructorDeclaration(member)
      )
        return true;
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const access = node.parent;
        return (
          !ts.isPropertyAccessExpression(access) ||
          access.name.text === "__proto__" ||
          access.name.text === "constructor" ||
          ts.isDeleteExpression(access.parent) ||
          (methods.has(access.name.text) && !!w.isWrite(access))
        );
      }
      return !!ts.forEachChild(node, unsafe);
    }
    return !unsafe(member);
  });
}

export function callbackArgument(
  w: Walk,
  receiver: ts.ParameterDeclaration,
): Arms {
  const arrow = receiver.parent;
  if (
    !ts.isArrowFunction(arrow) ||
    !ts.isIdentifier(receiver.name) ||
    receiver.initializer
  )
    return undefined;
  const call = arrow.parent;
  if (!ts.isCallExpression(call) || call.arguments.some(ts.isSpreadElement))
    return undefined;
  const helper = stableDeclaration(w, call.expression);
  if (
    !helper ||
    !ts.isFunctionDeclaration(helper) ||
    !helper.body ||
    helper.parameters.some(
      (p) => ts.isIdentifier(p.name) && p.name.text === "this",
    )
  )
    return undefined;
  const callback = helper.parameters[call.arguments.indexOf(arrow)];
  if (
    !callback ||
    !ts.isIdentifier(callback.name) ||
    callback.dotDotDotToken ||
    callback.initializer
  )
    return undefined;

  // The receiver must stay a receiver. Passing it on or assigning through
  // it could replace the very member being looked up.
  const called = new Set<string>();
  if (
    !onlyUses(arrow, receiver.name, (use) => {
      const access = use.parent;
      if (
        !ts.isPropertyAccessExpression(access) ||
        access.expression !== use ||
        !ts.isCallExpression(access.parent) ||
        access.parent.expression !== access
      )
        return false;
      called.add(access.name.text);
      return true;
    })
  )
    return undefined;

  const index = arrow.parameters.indexOf(receiver);
  const inputs: ts.Expression[] = [];
  const direct = onlyUses(helper, callback.name, (use) => {
    const site = use.parent;
    if (
      !ts.isCallExpression(site) ||
      site.expression !== use ||
      site.arguments.some(ts.isSpreadElement)
    )
      return false;
    const argument = site.arguments[index];
    if (!argument) return false;
    inputs.push(argument);
    return true;
  });
  if (!direct || !inputs.length) return undefined;

  const body = helper.body;
  return w.merge(inputs.map((input) => freshArgument(w, body, input, called)));
}

/** Only a private const passed straight to the callback can stand between
 * the invocation and a fresh instance or method literal. */
function freshArgument(
  w: Walk,
  body: ts.Block,
  input: ts.Expression,
  called: ReadonlySet<string>,
): Arms {
  let value = input;
  if (ts.isIdentifier(input)) {
    const declarations = declarationsOf(w.checker.getSymbolAtLocation(input));
    const [local] = declarations;
    if (
      declarations.length !== 1 ||
      !local ||
      !ts.isVariableDeclaration(local) ||
      !ts.isIdentifier(local.name) ||
      !local.initializer ||
      !(ts.getCombinedNodeFlags(local) & ts.NodeFlags.Const) ||
      !ts.isVariableDeclarationList(local.parent) ||
      !ts.isVariableStatement(local.parent.parent) ||
      local.parent.parent.parent !== body ||
      !onlyUses(body, local.name, (use) => use === input)
    )
      return undefined;
    value = local.initializer;
    if (ts.isObjectLiteralExpression(value))
      return preservesMethods(w, value.properties, called)
        ? w.arms(value)
        : undefined;
  }
  if (!ts.isNewExpression(value)) return undefined;
  const cls = stableDeclaration(w, value.expression);
  return cls &&
    ts.isClassDeclaration(cls) &&
    preservesMethods(w, cls.members, called)
    ? w.arms(value)
    : undefined;
}
