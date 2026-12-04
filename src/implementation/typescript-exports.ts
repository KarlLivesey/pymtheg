// SPDX-License-Identifier: MIT
// Export metadata: which declaration each module export names, whether it can
// be rewritten, and the members of CommonJS object-literal exports.
import ts from "typescript";
import { type ObservedGraph } from "./schema.js";
import {
  beginFile,
  budgetDiagnostic,
  checkBudget,
  rethrowUnlessBudget,
  type TsObservation,
} from "./typescript-observation.js";
import { sourceModule, symbolAt, unwrap } from "./typescript-syntax.js";

type ObservedExports = NonNullable<ObservedGraph["exports"]>;

function literalExportObject(
  obs: TsObservation,
  node: ts.Node,
  seen = new Set<ts.Node>(),
): ts.ObjectLiteralExpression | undefined {
  checkBudget(obs);
  if (seen.has(node)) return;
  seen.add(node);
  if (ts.isExpression(node)) node = unwrap(node);
  if (ts.isObjectLiteralExpression(node)) return node;
  if (
    (ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
    ts.isBinaryExpression(node.parent) &&
    node.parent.left === node
  )
    return literalExportObject(obs, node.parent.right, seen);
  if (
    (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) &&
    node.initializer
  )
    return literalExportObject(obs, node.initializer, seen);
  if (ts.isExportAssignment(node))
    return literalExportObject(obs, node.expression, seen);
  for (const d of symbolAt(obs, node)?.declarations ?? []) {
    const object = literalExportObject(obs, d, seen);
    if (object) return object;
  }
  return;
}

function exportIds(
  obs: TsObservation,
  node: ts.Node,
  seen = new Set<ts.Node>(),
): string[] {
  checkBudget(obs);
  if (seen.has(node)) return [];
  seen.add(node);
  const direct = obs.nodeIds.get(node);
  if (direct && obs.retainedIds.has(direct)) return [direct];
  if (ts.isExpression(node)) node = unwrap(node);
  if (
    (ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
    ts.isBinaryExpression(node.parent) &&
    node.parent.left === node
  )
    return exportIds(obs, node.parent.right, seen);
  if (
    (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) &&
    node.initializer
  )
    return exportIds(obs, node.initializer, seen);
  if (ts.isExportAssignment(node)) return exportIds(obs, node.expression, seen);
  const symbol = symbolAt(obs, node);
  return [
    ...new Set(
      (symbol?.declarations ?? []).flatMap((d) => exportIds(obs, d, seen)),
    ),
  ];
}

/** True when an object-literal member has a usable static name. */
function hasStaticName(
  property: ts.ObjectLiteralElementLike,
): property is ts.ObjectLiteralElementLike & {
  name: ts.Identifier | ts.StringLiteralLike | ts.NumericLiteral;
} {
  return (
    !!property.name &&
    (ts.isIdentifier(property.name) ||
      ts.isStringLiteralLike(property.name) ||
      ts.isNumericLiteral(property.name))
  );
}

type ExportFile = {
  obs: TsObservation;
  file: ts.SourceFile;
  seenNames: Set<string>;
  exports: ObservedExports;
};

function retainExport(
  context: ExportFile,
  exported: ts.Symbol,
  name: string,
  depth = 0,
  ancestors = new Set<ts.Symbol>(),
) {
  const { obs, file, seenNames } = context;
  checkBudget(obs);
  if (seenNames.has(name) || depth > 8 || ancestors.has(exported)) return;
  seenNames.add(name);
  ancestors.add(exported);
  const symbol =
    exported.flags & ts.SymbolFlags.Alias
      ? obs.checker.getAliasedSymbol(exported)
      : exported;
  const declarations = symbol.declarations ?? [];
  const ids = [...new Set(declarations.flatMap((d) => exportIds(obs, d)))];
  const bodies = ids.filter((id) => obs.implemented.has(id)),
    candidates = bodies.length ? bodies : ids;
  const writes = obs.exportWrites.get(file);
  const rewritten =
    (writes?.get(name) ?? 0) > 1 ||
    (writes?.get("") ?? 0) > 1 ||
    obs.mutated.has(symbol);
  const mutable =
    rewritten ||
    (obs.escaped.has(symbol) &&
      !declarations.some(
        (d) =>
          ts.isFunctionDeclaration(d) ||
          (ts.isVariableDeclaration(d) &&
            d.initializer &&
            (ts.isArrowFunction(d.initializer) ||
              ts.isFunctionExpression(d.initializer))),
      ));
  context.exports.push({
    file: file.fileName.slice(1),
    name,
    nodeId: candidates.length === 1 ? candidates[0]! : obs.nodeIds.get(file)!,
    ...(mutable || candidates.length !== 1
      ? { mutable: true, callableMutable: rewritten }
      : {}),
  });
  const declaration = symbol.valueDeclaration ?? declarations[0];
  if (
    !declaration ||
    candidates.some((id) =>
      ["function", "method"].includes(obs.byId.get(id)?.kind ?? ""),
    )
  )
    return;
  if (ts.isExternalModule(file)) return;
  const object = literalExportObject(obs, declaration);
  if (!object) return;
  for (const property of object.properties) {
    checkBudget(obs);
    if (!hasStaticName(property)) continue;
    const member = symbolAt(obs, property.name);
    if (member)
      retainExport(
        context,
        member,
        name + "." + property.name.text,
        depth + 1,
        new Set(ancestors),
      );
  }
}

function observeFileExports(
  obs: TsObservation,
  file: ts.SourceFile,
  module: ts.Symbol,
  exports: ObservedExports,
) {
  const context: ExportFile = { obs, file, seenNames: new Set(), exports };
  const values = ts.isExternalModule(file)
    ? obs.checker.getExportsOfModule(module)
    : [...(module.exports?.values() ?? [])];
  for (const exported of values) {
    if (exported.name !== "export=") {
      retainExport(context, exported, exported.name);
      continue;
    }
    retainExport(context, exported, "default");
    for (const declaration of exported.declarations ?? []) {
      const object = literalExportObject(obs, declaration);
      for (const property of object?.properties ?? []) {
        checkBudget(obs);
        if (!hasStaticName(property)) continue;
        const member = symbolAt(obs, property.name);
        if (member) retainExport(context, member, property.name.text);
      }
    }
  }
}

/** Export metadata for every parsed module; budget stops make a file opaque. */
export function observeExports(obs: TsObservation) {
  const opaqueExportFiles: string[] = [];
  const exports: ObservedExports = [];
  for (const file of obs.virtual.values()) {
    if (
      obs.declarationFailures.has(file.fileName) ||
      obs.parseFailures.has(file.fileName)
    )
      continue;
    const module = sourceModule(obs, file);
    if (!module) continue;
    beginFile(obs, file);
    try {
      observeFileExports(obs, file, module, exports);
    } catch (error) {
      rethrowUnlessBudget(obs, error);
      opaqueExportFiles.push(file.fileName.slice(1));
      obs.relationshipFailures.add(file.fileName);
      budgetDiagnostic(obs, file, "export metadata");
    }
  }
  return { opaqueExportFiles, exports };
}
