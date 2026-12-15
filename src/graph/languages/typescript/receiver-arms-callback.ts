// SPDX-License-Identifier: MIT
/** The argument supplied to an inline arrow by a project helper. */
import ts from "typescript";
import { preservesMethods, stableDeclaration } from "./receiver-arms-fresh.js";
import { type Arms, declarationsOf, type Walk } from "./receiver-arms-walk.js";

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
