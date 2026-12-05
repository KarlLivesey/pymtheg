// SPDX-License-Identifier: MIT
// Static target resolution: a call or type resolves to one captured
// declaration only when no observed write, escape or ambiguous export can
// change which declaration runs.
import ts from "typescript";
import { instanceClassForThis } from "./mutations.js";
import { checkBudget, type TsObservation } from "./typescript-observation.js";
import { requireOrigin } from "./typescript-origins.js";
import {
  commonjsName,
  isRequireCall,
  resolveModule,
  symbolAt,
  unwrap,
} from "./typescript-syntax.js";

function stableCommonJS(obs: TsObservation, node: ts.Node): boolean {
  const origin = requireOrigin(obs, node);
  if (!origin) return true;
  if (!origin.file) return false;
  const pending = [origin.file],
    seen = new Set<ts.SourceFile>();
  while (pending.length) {
    checkBudget(obs);
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (obs.ambiguousExports.has(file)) return false;
    pending.push(...(obs.exportForwards.get(file) ?? []));
  }
  // TypeScript can jump through a barrel or object export directly to a final
  // declaration. Check its captured source before any symbol-cache result.
  if (
    symbolAt(obs, node)?.declarations?.some((d) =>
      obs.ambiguousExports.has(d.getSourceFile()),
    )
  )
    return false;
  const writes = obs.exportWrites.get(origin.file);
  return (
    !obs.ambiguousExports.has(origin.file) &&
    (writes?.get("") ?? 0) <= 1 &&
    (origin.name === undefined || (writes?.get(origin.name) ?? 0) <= 1)
  );
}

export function stableReceiver(
  obs: TsObservation,
  expression: ts.Expression,
  callableIdentity = false,
): boolean {
  if (ts.isClassExpression(expression)) return false;
  if (!stableCommonJS(obs, expression)) return false;
  const receiverCache = obs.receiverCaches[callableIdentity ? 1 : 0];
  if (
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "require" &&
    expression.arguments.length === 1 &&
    ts.isStringLiteral(expression.arguments[0]!)
  ) {
    const resolved = resolveModule(
      obs,
      expression.arguments[0].text,
      expression.getSourceFile().fileName,
    );
    const file = resolved
      ? obs.virtual.get(resolved.resolvedFileName)
      : undefined;
    if (file && obs.ambiguousExports.has(file)) return false;
  }
  // Types/casts do not identify the runtime object or its overriding method.
  if (ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression))
    return false;
  if (expression.kind === ts.SyntaxKind.ThisKeyword) {
    if (obs.sourcePaths.size > obs.virtual.size) return false;
    const owner = instanceClassForThis(expression);
    if (
      !owner ||
      !ts.isClassDeclaration(owner) ||
      owner.heritageClauses?.some(
        (c) => c.token === ts.SyntaxKind.ExtendsKeyword,
      )
    )
      return false;
    const symbol = symbolAt(obs, owner.name ?? owner);
    if (
      symbol &&
      (obs.extendedClasses.has(symbol) ||
        obs.escaped.has(symbol) ||
        obs.mutated.has(symbol))
    )
      return false;
  }

  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  )
    return stableReceiver(obs, expression.expression, callableIdentity);
  if (
    ts.isObjectLiteralExpression(expression) &&
    expression.properties.some((p) =>
      ts.isSpreadAssignment(p)
        ? !stableReceiver(obs, p.expression)
        : ts.isPropertyAssignment(p) &&
          p.name.getText() === "__proto__" &&
          !stableReceiver(obs, p.initializer),
    )
  )
    return false;
  if (
    ts.isConditionalExpression(expression) ||
    ts.isBinaryExpression(expression)
  )
    return false;
  const symbol = symbolAt(obs, expression);
  if (
    symbol &&
    ((!callableIdentity && obs.escaped.has(symbol)) ||
      obs.mutated.has(symbol) ||
      symbol.declarations?.some(ts.isParameter) ||
      (symbol.declarations?.filter(ts.isVariableDeclaration).length ?? 0) > 1)
  )
    return false;
  if (symbol?.declarations?.some(ts.isBindingElement)) {
    for (const declaration of symbol.declarations) {
      if (!ts.isBindingElement(declaration)) continue;
      let root: ts.Node = declaration.parent;
      while (
        ts.isBindingElement(root) ||
        ts.isObjectBindingPattern(root) ||
        ts.isArrayBindingPattern(root)
      )
        root = root.parent;
      if (
        !ts.isVariableDeclaration(root) ||
        !root.initializer ||
        !stableReceiver(obs, root.initializer, callableIdentity)
      )
        return false;
    }
  }
  if (
    (ts.isPropertyAccessExpression(expression) ||
      ts.isElementAccessExpression(expression)) &&
    !stableReceiver(obs, expression.expression)
  )
    return false;
  if (symbol) {
    if (receiverCache.has(symbol)) return receiverCache.get(symbol)!;
    receiverCache.set(symbol, false);
    const binding = symbol.declarations?.find(
      (
        d,
      ): d is
        | ts.VariableDeclaration
        | ts.PropertyAssignment
        | ts.PropertyDeclaration =>
        ts.isVariableDeclaration(d) ||
        ts.isPropertyAssignment(d) ||
        ts.isPropertyDeclaration(d),
    );
    const typedReceiver =
      binding &&
      "type" in binding &&
      binding.type &&
      !(
        binding.initializer &&
        (ts.isArrowFunction(binding.initializer) ||
          ts.isFunctionExpression(binding.initializer))
      );
    const stable =
      !typedReceiver &&
      (!binding?.initializer ||
        stableReceiver(obs, binding.initializer, callableIdentity));
    receiverCache.set(symbol, stable);
    return stable;
  }
  if (ts.isNewExpression(expression)) {
    if (ts.isClassExpression(expression.expression)) return false;
    let symbol = symbolAt(obs, expression.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = obs.checker.getAliasedSymbol(symbol);
    if (
      symbol?.declarations?.some(
        (d) =>
          ts.isClassDeclaration(d) &&
          d.heritageClauses?.some(
            (c) => c.token === ts.SyntaxKind.ExtendsKeyword,
          ),
      )
    )
      return false;
    return stableReceiver(obs, expression.expression);
  }
  if (ts.isCallExpression(expression)) return isRequireCall(expression);
  return true;
}

function staticProperty(
  obs: TsObservation,
  value: ts.Expression,
  key: string,
  seen = new Set<ts.Symbol>(),
): string | undefined {
  if (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isSatisfiesExpression(value)
  )
    return staticProperty(obs, value.expression, key, seen);
  if (ts.isIdentifier(value)) {
    let symbol = symbolAt(obs, value);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = obs.checker.getAliasedSymbol(symbol);
    if (!symbol || seen.has(symbol) || obs.mutated.has(symbol))
      return undefined;
    seen.add(symbol);
    const declaration = symbol.declarations?.find(ts.isVariableDeclaration);
    return declaration?.initializer
      ? staticProperty(obs, declaration.initializer, key, seen)
      : undefined;
  }
  if (
    !ts.isObjectLiteralExpression(value) ||
    value.properties.some(ts.isSpreadAssignment)
  )
    return undefined;
  const properties = value.properties.filter(
    (p) =>
      p.name &&
      (ts.isIdentifier(p.name) ||
        ts.isStringLiteral(p.name) ||
        ts.isNumericLiteral(p.name)) &&
      p.name.text === key,
  );
  if (properties.length !== 1) return undefined;
  const property = properties[0]!;
  if (
    ts.isGetAccessorDeclaration(property) ||
    ts.isSetAccessorDeclaration(property)
  )
    return undefined;
  const id = obs.nodeIds.get(property);
  if (id && obs.retainedIds.has(id) && !obs.bindingIds.has(id)) return id;
  if (ts.isPropertyAssignment(property))
    return target(obs, property.initializer) ?? undefined;
  if (ts.isShorthandPropertyAssignment(property)) {
    const symbol = obs.checker.getShorthandAssignmentValueSymbol(property);
    const declaration = symbol?.declarations?.find(ts.isFunctionDeclaration);
    if (declaration && !obs.mutated.has(symbol!))
      return obs.nodeIds.get(declaration);
  }
  return undefined;
}

export function typeTarget(
  obs: TsObservation,
  expression: ts.Node,
): string | null | undefined {
  // A type reference identifies a declaration, not a runtime dispatch value.
  // Mutating a class's static state cannot change that type identity.
  const symbol = symbolAt(obs, expression);
  const ids = new Set(
    (symbol?.declarations ?? [])
      .filter(
        (declaration) =>
          ts.isClassDeclaration(declaration) ||
          ts.isInterfaceDeclaration(declaration) ||
          ts.isTypeAliasDeclaration(declaration) ||
          ts.isEnumDeclaration(declaration),
      )
      .map((declaration) => obs.nodeIds.get(declaration))
      .filter((id): id is string => !!id && obs.retainedIds.has(id)),
  );
  return ids.size === 1 ? [...ids][0] : ids.size ? undefined : null;
}

/** True when a declaration is a CommonJS export assignment target. */
function isCommonjsExportTarget(d: ts.Declaration) {
  return (
    (ts.isPropertyAccessExpression(d) || ts.isElementAccessExpression(d)) &&
    ts.isBinaryExpression(d.parent) &&
    d.parent.left === d &&
    commonjsName(d, unwrap(d.parent.right), true) !== null
  );
}

/** The stable receiver and export shape a member access must have to resolve. */
function stableMemberAccess(
  obs: TsObservation,
  expression: ts.PropertyAccessExpression | ts.ElementAccessExpression,
) {
  if (!stableReceiver(obs, expression.expression)) return false;
  const key = ts.isPropertyAccessExpression(expression)
    ? expression.name.text
    : ts.isStringLiteral(expression.argumentExpression)
      ? expression.argumentExpression.text
      : null;
  const moduleDeclarations =
    obs.checker.getTypeAtLocation(expression.expression).getSymbol()
      ?.declarations ?? [];
  for (const declaration of moduleDeclarations) {
    if (obs.ambiguousExports.has(declaration.getSourceFile())) return false;
    if (ts.isSourceFile(declaration)) {
      if (obs.ambiguousExports.has(declaration)) return false;
      const writes = obs.exportWrites.get(declaration);
      if (
        (writes?.get("") ?? 0) > 1 ||
        (key !== null && (writes?.get(key) ?? 0) > 1)
      )
        return false;
    }
  }
  return true;
}

/**
 * The captured declaration a call expression runs: an id, null when the
 * target is outside the project, or undefined when it cannot be decided.
 */
export function target(
  obs: TsObservation,
  expression: ts.Node,
): string | null | undefined {
  if (
    !obs.mutationComplete ||
    obs.declarationFailures.has(expression.getSourceFile().fileName)
  )
    return undefined;
  if (expression.kind === ts.SyntaxKind.SuperKeyword) {
    const owner = instanceClassForThis(expression);
    const symbol = owner && symbolAt(obs, owner.name ?? owner);
    const base = owner?.heritageClauses?.find(
      (c) => c.token === ts.SyntaxKind.ExtendsKeyword,
    )?.types[0]?.expression;
    if (
      !owner ||
      !base ||
      (symbol && (obs.mutated.has(symbol) || obs.escaped.has(symbol))) ||
      !stableReceiver(obs, base, true)
    )
      return undefined;
  }
  if (!stableCommonJS(obs, expression)) return undefined;
  if (ts.isIdentifier(expression) && !stableReceiver(obs, expression, true))
    return undefined;
  if (
    (ts.isPropertyAccessExpression(expression) ||
      ts.isElementAccessExpression(expression)) &&
    !stableMemberAccess(obs, expression)
  )
    return undefined;
  if (ts.isElementAccessExpression(expression)) {
    const key = obs.checker.getTypeAtLocation(expression.argumentExpression);
    if (
      !(
        key.flags &
        (ts.TypeFlags.StringLiteral |
          ts.TypeFlags.NumberLiteral |
          ts.TypeFlags.UniqueESSymbol)
      )
    )
      return undefined; // Do not fall back to an ambiguous computed signature.
  }
  let symbol = symbolAt(obs, expression);
  if (
    !symbol &&
    ts.isElementAccessExpression(expression) &&
    (ts.isStringLiteral(expression.argumentExpression) ||
      ts.isNumericLiteral(expression.argumentExpression))
  )
    symbol = obs.checker
      .getTypeAtLocation(expression.expression)
      .getProperty(expression.argumentExpression.text);

  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = obs.checker.getAliasedSymbol(symbol);
  if (!symbol) return null;
  return symbolTarget(obs, expression, symbol);
}

function symbolTarget(
  obs: TsObservation,
  expression: ts.Node,
  symbol: ts.Symbol,
): string | null | undefined {
  const { targetCache } = obs;
  const declarations = symbol.declarations ?? [];
  if (
    declarations.some((d) =>
      obs.declarationFailures.has(d.getSourceFile().fileName),
    )
  )
    return undefined;
  if (declarations.some((d) => obs.writtenInstanceMembers.has(d)))
    return undefined;
  if (targetCache.has(symbol)) return targetCache.get(symbol);
  if (
    declarations.some(
      (d) => ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d),
    )
  )
    return undefined;
  if (declarations.filter(isCommonjsExportTarget).length > 1) return undefined;
  if (
    obs.mutated.has(symbol) ||
    declarations.some(ts.isParameter) ||
    declarations.filter(ts.isVariableDeclaration).length > 1 ||
    (declarations.some(ts.isBindingElement) &&
      !stableReceiver(obs, expression as ts.Expression))
  )
    return undefined;
  const assignedExport = declarations.find(isCommonjsExportTarget);
  if (
    assignedExport &&
    ts.isBinaryExpression(assignedExport.parent) &&
    (ts.isIdentifier(assignedExport.parent.right) ||
      ts.isPropertyAccessExpression(assignedExport.parent.right))
  ) {
    targetCache.set(symbol, undefined);
    const resolved = target(obs, assignedExport.parent.right);
    targetCache.set(symbol, resolved);
    return resolved;
  }
  const destructured = declarations.find(ts.isBindingElement);
  if (destructured) {
    targetCache.set(symbol, undefined);
    const pattern = destructured.parent,
      root = pattern.parent;
    const name = destructured.propertyName ?? destructured.name;
    const resolved =
      !destructured.initializer &&
      ts.isObjectBindingPattern(pattern) &&
      ts.isVariableDeclaration(root) &&
      root.initializer &&
      (ts.isIdentifier(name) || ts.isStringLiteral(name))
        ? staticProperty(obs, root.initializer, name.text)
        : undefined;
    targetCache.set(symbol, resolved);
    return resolved;
  }
  const binding = declarations.find(ts.isVariableDeclaration);
  if (
    binding?.initializer &&
    (!obs.nodeIds.has(binding) || obs.bindingIds.has(obs.nodeIds.get(binding)!))
  ) {
    let value = binding.initializer;
    while (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isSatisfiesExpression(value)
    )
      value = value.expression;
    // Follow actual static aliases, not a structurally compatible call signature.
    // TypeScript may collapse a choice of several functions into one signature.
    targetCache.set(symbol, undefined);
    if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) {
      const resolved = target(obs, value);
      targetCache.set(symbol, resolved);
      return resolved;
    }
    if (!isRequireCall(value)) return undefined;
  }
  const ids = [
    ...new Set(
      declarations
        .map((declaration) => obs.nodeIds.get(declaration))
        .filter(
          (id): id is string =>
            !!id && obs.retainedIds.has(id) && !obs.bindingIds.has(id),
        ),
    ),
  ];
  const bodies = ids.filter((id) => obs.implemented.has(id));
  const candidates = bodies.length ? bodies : ids;
  const resolved = candidates.length > 1 ? undefined : (candidates[0] ?? null);
  targetCache.set(symbol, resolved);
  return resolved;
}
