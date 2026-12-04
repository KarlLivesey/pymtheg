// SPDX-License-Identifier: MIT
// CommonJS require origins: which captured module (and member) a value came
// from, solved as a fixed point over assignments independent of statement order.
import ts from "typescript";
import { type ObservedGraph } from "./schema.js";
import {
  beginFile,
  budgetDiagnostic,
  checkBudget,
  rethrowUnlessBudget,
  type EscapeSite,
  type MutationWrite,
  type RequiredOrigin,
  type TsObservation,
} from "./typescript-observation.js";
import { literalKey, resolveModule } from "./typescript-syntax.js";

const originKey = (o: RequiredOrigin) =>
  o.path + "\0" + o.name + "\0" + o.nested;

function registerOrigin(
  obs: TsObservation,
  symbol: ts.Symbol,
  node: ts.Node,
  field?: string,
  nested?: true,
) {
  const values = obs.originSources.get(symbol) ?? [];
  values.push({
    node,
    ...(field !== undefined ? { field } : {}),
    ...(nested ? { nested } : {}),
  });
  obs.originSources.set(symbol, values);
  originDependencies(obs, node, symbol);
}

function requiredSymbolAt(obs: TsObservation, node: ts.Node) {
  if (obs.requiredSymbolCache.has(node))
    return obs.requiredSymbolCache.get(node);
  const symbol =
    ts.isIdentifier(node) &&
    ts.isShorthandPropertyAssignment(node.parent) &&
    node.parent.name === node
      ? obs.checker.getShorthandAssignmentValueSymbol(node.parent)
      : obs.checker.getSymbolAtLocation(node);
  obs.requiredSymbolCache.set(node, symbol);
  return symbol;
}

function originDependencies(
  obs: TsObservation,
  node: ts.Node,
  owner: ts.Symbol,
) {
  checkBudget(obs);
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    originDependencies(obs, node.expression, owner);
    return;
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0]!)
  ) {
    obs.requiredSymbols.add(owner);
    return;
  }
  if (ts.isIdentifier(node)) {
    const symbol = requiredSymbolAt(obs, node);
    if (symbol) {
      const users = obs.requiredConsumers.get(symbol) ?? new Set<ts.Symbol>();
      users.add(owner);
      obs.requiredConsumers.set(symbol, users);
    }
    return;
  }
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    originDependencies(obs, node.expression, owner);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    originDependencies(obs, node.whenTrue, owner);
    originDependencies(obs, node.whenFalse, owner);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    if (
      [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.CommaToken].includes(
        node.operatorToken.kind,
      )
    )
      originDependencies(obs, node.right, owner);
    else if (
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.BarBarEqualsToken,
        ts.SyntaxKind.AmpersandAmpersandEqualsToken,
        ts.SyntaxKind.QuestionQuestionEqualsToken,
      ].includes(node.operatorToken.kind)
    ) {
      originDependencies(obs, node.left, owner);
      originDependencies(obs, node.right, owner);
    }
  }
}

/** Records every captured assignment source, independent of statement order. */
export function collectAssignmentOrigins(obs: TsObservation) {
  for (const file of obs.virtual.values()) {
    beginFile(obs, file);
    try {
      const visit = (node: ts.Node) => {
        checkBudget(obs);
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          ts.isIdentifier(node.left)
        ) {
          const symbol = requiredSymbolAt(obs, node.left);
          if (symbol) registerOrigin(obs, symbol, node.right);
        }
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer
        ) {
          const symbol = requiredSymbolAt(obs, node.name);
          if (symbol) registerOrigin(obs, symbol, node.initializer);
        }
        if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
          let root: ts.Node = node.parent;
          while (
            ts.isBindingElement(root) ||
            ts.isObjectBindingPattern(root) ||
            ts.isArrayBindingPattern(root)
          )
            root = root.parent;
          const symbol = requiredSymbolAt(obs, node.name);
          if (symbol && ts.isVariableDeclaration(root) && root.initializer) {
            let binding: ts.Node = node;
            const fields: string[] = [];
            while (binding !== root) {
              if (ts.isBindingElement(binding)) {
                const name = binding.propertyName ?? binding.name;
                if (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
                  fields.unshift(name.text);
              }
              binding = binding.parent;
            }
            registerOrigin(
              obs,
              symbol,
              root.initializer,
              fields[0],
              fields.length > 1 ? true : undefined,
            );
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    } catch (error) {
      rethrowUnlessBudget(obs, error);
      obs.relationshipFailures.add(file.fileName);
      budgetDiagnostic(obs, file, "assignment origins");
      obs.originsComplete = false;
    }
  }
}

/** Propagates require origins through consumers until nothing changes. */
export function solveOrigins(obs: TsObservation) {
  const originQueue = [...obs.requiredSymbols];
  for (let i = 0; i < originQueue.length; i++)
    for (const user of obs.requiredConsumers.get(originQueue[i]!) ?? [])
      if (!obs.requiredSymbols.has(user)) {
        obs.requiredSymbols.add(user);
        originQueue.push(user);
      }
  const originVisits = new Map<ts.SourceFile, number>();
  let originFile = [...obs.virtual.values()][0]!;
  try {
    obs.solvingOrigins = true;
    const originPending = [
        ...(obs.originsComplete
          ? obs.requiredSymbols
          : obs.originSources.keys()),
      ],
      originQueued = new Set(originPending);
    for (let i = 0; i < originPending.length; i++) {
      const symbol = originPending[i]!;
      originQueued.delete(symbol);
      const known = new Map(
        (obs.originValues.get(symbol) ?? []).map((o) => [originKey(o), o]),
      );
      const before = known.size;
      for (const source of obs.originSources.get(symbol) ?? []) {
        originFile = source.node.getSourceFile();
        beginFile(obs, originFile);
        obs.budget.fileVisits = originVisits.get(originFile) ?? 0;
        for (const origin of requireOrigins(obs, source.node)) {
          checkBudget(obs);
          const value =
            source.field !== undefined
              ? {
                  ...origin,
                  name: origin.name ?? source.field,
                  ...(origin.name !== undefined || source.nested
                    ? { nested: true as const }
                    : {}),
                }
              : origin;
          known.set(originKey(value), value);
        }
        originVisits.set(originFile, obs.budget.fileVisits);
      }
      if (known.size === before) continue;
      obs.originValues.set(symbol, [...known.values()]);
      for (const user of obs.requiredConsumers.get(symbol) ?? [])
        if (!originQueued.has(user)) {
          originQueued.add(user);
          originPending.push(user);
        }
    }
  } catch (error) {
    rethrowUnlessBudget(obs, error);
    obs.originsComplete = false;
    for (const file of obs.virtual.values())
      obs.relationshipFailures.add(file.fileName);
    budgetDiagnostic(obs, originFile, "require origin fixed point");
  } finally {
    obs.solvingOrigins = false;
  }
}

export function requireOrigins(
  obs: TsObservation,
  node: ts.Node,
  seen = new Set<ts.Symbol>(),
): RequiredOrigin[] {
  if (obs.solvingOrigins) checkBudget(obs);
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return requireOrigins(obs, node.expression, seen);
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0]!)
  ) {
    const resolved = resolveModule(
      obs,
      node.arguments[0].text,
      node.getSourceFile().fileName,
    );
    if (!resolved) return [];
    const file = obs.virtual.get(resolved.resolvedFileName);
    return [{ path: resolved.resolvedFileName, ...(file ? { file } : {}) }];
  }
  if (ts.isBinaryExpression(node)) {
    if (
      [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.CommaToken].includes(
        node.operatorToken.kind,
      )
    )
      return requireOrigins(obs, node.right, seen);
    if (
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.BarBarEqualsToken,
        ts.SyntaxKind.AmpersandAmpersandEqualsToken,
        ts.SyntaxKind.QuestionQuestionEqualsToken,
      ].includes(node.operatorToken.kind)
    )
      return [
        ...requireOrigins(obs, node.left, new Set(seen)),
        ...requireOrigins(obs, node.right, new Set(seen)),
      ];
  }
  if (ts.isConditionalExpression(node))
    return [
      ...requireOrigins(obs, node.whenTrue, new Set(seen)),
      ...requireOrigins(obs, node.whenFalse, new Set(seen)),
    ];
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    const origins = requireOrigins(obs, node.expression, seen);
    if (!origins.length) return [];
    const name = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : literalKey(obs, node.argumentExpression);
    return origins.map((origin) => ({
      ...origin,
      ...(origin.name !== undefined
        ? { nested: true as const }
        : name !== undefined
          ? { name }
          : { nested: true as const }),
    }));
  }
  if (ts.isIdentifier(node)) {
    const symbol = requiredSymbolAt(obs, node);
    return symbol ? (obs.originValues.get(symbol) ?? []) : [];
  }
  return [];
}

export function requireOrigin(
  obs: TsObservation,
  node: ts.Node,
): RequiredOrigin | undefined {
  return requireOrigins(obs, node)[0];
}

export function requiredWrites(
  obs: TsObservation,
  write: MutationWrite,
): NonNullable<ObservedGraph["escapedImports"]> {
  if (!write.target || (ts.isIdentifier(write.target) && !write.receiver))
    return [];
  return requireOrigins(obs, write.target).map((origin) => ({
    file: origin.path.slice(1),
    name: origin.name ?? "*",
    ...(origin.name === undefined
      ? { moduleObject: true as const }
      : origin.nested || write.receiver
        ? { memberObject: true as const }
        : {}),
  }));
}

export function requiredEscapes(
  obs: TsObservation,
  site: EscapeSite,
): NonNullable<ObservedGraph["escapedImports"]> {
  let value = site.site;
  // A receiver used to read/call a member is not an escape of its container.
  while (
    value.parent &&
    (((ts.isPropertyAccessExpression(value.parent) ||
      ts.isElementAccessExpression(value.parent)) &&
      value.parent.expression === value) ||
      ts.isParenthesizedExpression(value.parent) ||
      ts.isAsExpression(value.parent) ||
      ts.isTypeAssertionExpression(value.parent) ||
      ts.isNonNullExpression(value.parent) ||
      ts.isSatisfiesExpression(value.parent))
  )
    value = value.parent;
  const projected = requireOrigins(obs, value);
  return (projected.length ? projected : requireOrigins(obs, site.target)).map(
    (origin) => ({
      file: origin.path.slice(1),
      name: origin.name ?? "*",
      ...(origin.name === undefined
        ? { moduleObject: true as const }
        : { memberObject: true as const }),
    }),
  );
}
