// SPDX-License-Identifier: MIT
// Receiver writes: which symbols, instance members and classes lose their
// apparent structural identity because something writes through them.
import ts from "typescript";
import { instanceClassForThis } from "./mutations.js";
import { checkBudget, type TsObservation } from "./typescript-observation.js";
import { literalKey, symbolAt } from "./typescript-syntax.js";

// For an unclassified expression, retain only instance-origin uncertainty.
// A function used to compute an object/key is not thereby rebound or mutated.
function escapeInstanceOrigins(obs: TsObservation, value: ts.Node) {
  if (obs.instanceOriginsVisited.has(value)) return;
  obs.instanceOriginsVisited.add(value);
  try {
    checkBudget(obs);
    if (value.kind === ts.SyntaxKind.ThisKeyword) {
      const owner = instanceClassForThis(value);
      if (owner) {
        const symbol =
          symbolAt(obs, owner.name ?? owner) ??
          obs.checker.getTypeAtLocation(owner).symbol;
        if (symbol) obs.escaped.add(symbol);
      }
      return;
    }
    if (ts.isIdentifier(value)) {
      const symbol = symbolAt(obs, value);
      if (!symbol) return;
      for (const source of obs.originSources.get(symbol) ?? [])
        escapeInstanceOrigins(obs, source.node);
      for (const declaration of symbol.declarations ?? []) {
        if (ts.isVariableDeclaration(declaration) && declaration.initializer)
          escapeInstanceOrigins(obs, declaration.initializer);
        if (ts.isBindingElement(declaration)) {
          let root: ts.Node = declaration;
          while (!ts.isVariableDeclaration(root) && !ts.isSourceFile(root))
            root = root.parent;
          if (ts.isVariableDeclaration(root) && root.initializer)
            escapeInstanceOrigins(obs, root.initializer);
        }
      }
      return;
    }
    ts.forEachChild(value, (child) => escapeInstanceOrigins(obs, child));
  } catch (error) {
    // A partial walk must never masquerade as completed origin coverage.
    obs.instanceOriginsVisited.clear();
    throw error;
  }
}

// Mutation of a receiver (including through a static alias) invalidates its
// apparent structural method identity. This is deliberately flow-insensitive.
export function markReceiver(
  obs: TsObservation,
  value: ts.Expression,
  seen = new Set<ts.Symbol>(),
  trackedInstanceMember = false,
) {
  checkBudget(obs);
  // Instance members are tracked by their own symbols. Writing this.x does
  // not rebind the constructor; unknown receiver writes are escapes below.
  if (value.kind === ts.SyntaxKind.ThisKeyword) {
    const owner = instanceClassForThis(value);
    if (owner) {
      if (!trackedInstanceMember) {
        const symbol =
          symbolAt(obs, owner.name ?? owner) ??
          obs.checker.getTypeAtLocation(owner).symbol;
        if (symbol) obs.escaped.add(symbol);
      }
      return;
    }
  }
  if (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isSatisfiesExpression(value)
  ) {
    markReceiver(obs, value.expression, seen, trackedInstanceMember);
    return;
  }
  if (
    ts.isPropertyAccessExpression(value) ||
    ts.isElementAccessExpression(value)
  ) {
    if (!symbolAt(obs, value.expression)?.declarations?.some(ts.isSourceFile))
      markReceiver(obs, value.expression, seen, trackedInstanceMember);
  }
  if (
    ts.isIdentifier(value) &&
    (value.text === "exports" || value.text === "module")
  )
    obs.ambiguousExports.add(value.getSourceFile());
  // Unclassified containers can still carry this through arrays, calls,
  // conditionals or comma expressions. Never silently discard that origin.
  if (
    !ts.isIdentifier(value) &&
    !ts.isPropertyAccessExpression(value) &&
    !ts.isElementAccessExpression(value) &&
    !ts.isFunctionLike(value)
  )
    escapeInstanceOrigins(obs, value);
  const symbol = symbolAt(obs, value);
  if (!symbol || seen.has(symbol)) return;
  seen.add(symbol);
  obs.mutated.add(symbol);
  for (const declaration of symbol.declarations ?? []) {
    if (ts.isVariableDeclaration(declaration) && declaration.initializer)
      markReceiver(obs, declaration.initializer, seen, trackedInstanceMember);
    if (ts.isBindingElement(declaration)) {
      let root: ts.Node = declaration;
      while (!ts.isVariableDeclaration(root) && !ts.isSourceFile(root))
        root = root.parent;
      if (ts.isVariableDeclaration(root) && root.initializer)
        markReceiver(obs, root.initializer, seen);
    }
  }
}

function unwrapInstance(value: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isSatisfiesExpression(value)
  )
    value = value.expression;
  return value;
}

/** Marks the instance members a `this`-rooted write reaches; false if untracked. */
export function markInstanceMember(obs: TsObservation, target: ts.Expression) {
  let value = unwrapInstance(target),
    key: string | null = null;
  const seen = new Set<ts.Symbol>();
  while (true) {
    checkBudget(obs);
    if (
      ts.isPropertyAccessExpression(value) ||
      ts.isElementAccessExpression(value)
    ) {
      key = ts.isPropertyAccessExpression(value)
        ? value.name.text
        : (literalKey(obs, value.argumentExpression) ?? null);
      value = unwrapInstance(value.expression);
    } else if (ts.isIdentifier(value)) {
      const symbol = symbolAt(obs, value);
      if (!symbol || seen.has(symbol)) return false;
      seen.add(symbol);
      const declaration = symbol.declarations?.find(ts.isVariableDeclaration);
      if (!declaration?.initializer) return false;
      value = unwrapInstance(declaration.initializer);
    } else break;
  }
  if (value.kind !== ts.SyntaxKind.ThisKeyword) return false;
  const owner = instanceClassForThis(value);
  if (!owner) return false;
  if (key === null || key === "__proto__" || key === "constructor") {
    const symbol = symbolAt(obs, owner.name ?? owner);
    if (symbol) obs.escaped.add(symbol);
    return false;
  }
  let members = obs.instanceMembers.get(owner);
  if (!members) {
    members = new Map();
    obs.instanceMembers.set(owner, members);
    for (const member of owner.members) {
      checkBudget(obs);
      const name = member.name;
      if (!name) continue;
      const memberKey = ts.isComputedPropertyName(name)
        ? literalKey(obs, name.expression)
        : ts.isIdentifier(name) ||
            ts.isStringLiteralLike(name) ||
            ts.isNumericLiteral(name)
          ? name.text
          : undefined;
      if (memberKey !== undefined) {
        const group = members.get(memberKey) ?? [];
        group.push(member);
        members.set(memberKey, group);
      }
    }
  }
  for (const member of members.get(key) ?? []) {
    obs.writtenInstanceMembers.add(member);
    const symbol = symbolAt(obs, member.name!);
    if (symbol) obs.mutated.add(symbol);
  }
  return true;
}
