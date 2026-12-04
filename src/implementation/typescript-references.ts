// SPDX-License-Identifier: MIT
// The relationship pass: call, type, reference and import edges from each
// captured file's owners to the declarations they resolve to.
import ts from "typescript";
import {
  importedTarget,
  targetKind,
  targetLabel,
} from "./typescript-import-targets.js";
import {
  beginFile,
  budgetDiagnostic,
  checkBudget,
  rethrowUnlessBudget,
  type TsObservation,
} from "./typescript-observation.js";
import { resolveModule, span, symbolAt } from "./typescript-syntax.js";
import { stableReceiver, target, typeTarget } from "./typescript-targets.js";

type ReferencePass = {
  obs: TsObservation;
  file: ts.SourceFile;
  referenceIds: Set<string>;
  referencePairs: Set<string>;
  initializerBindings: Map<ts.Node, string[]>;
};

function callOrTypeEdge(
  pass: ReferencePass,
  node: ts.CallExpression | ts.NewExpression | ts.TypeReferenceNode,
) {
  const { obs, file } = pass;
  const expression = ts.isTypeReferenceNode(node)
    ? node.typeName
    : node.expression;
  const resolved = ts.isTypeReferenceNode(node)
    ? typeTarget(obs, expression)
    : target(obs, expression);
  const to = resolved ?? null;
  const imported = !to ? importedTarget(obs, expression) : undefined;
  obs.edges.push({
    ...(imported ? { importTarget: imported } : {}),
    from: obs.owners.get(node)!,
    to,
    targetName: targetLabel(obs, expression, file),
    kind: ts.isTypeReferenceNode(node) ? "uses-type" : "calls",
    resolution: to ? "resolved" : "unresolved",
    targetKind: targetKind(obs, expression, to),
    span: span(node, file),
  });
  for (
    let ancestor: ts.Node | undefined = node;
    ancestor && !ts.isStatement(ancestor);
    ancestor = ancestor.parent
  ) {
    checkBudget(obs);
    for (const from of pass.initializerBindings.get(ancestor) ?? []) {
      checkBudget(obs);
      obs.edges.push({ ...obs.edges.at(-1)!, from, span: span(node, file) });
    }
  }
}

function isValueReference(node: ts.Node) {
  return (
    (ts.isIdentifier(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
    !ts.isTypeNode(node.parent) &&
    !ts.isImportSpecifier(node.parent) &&
    !ts.isImportClause(node.parent) &&
    !ts.isNamespaceImport(node.parent) &&
    !(
      (ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent)) &&
      node.parent.expression === node
    ) &&
    !(
      ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
    ) &&
    !("name" in node.parent && node.parent.name === node)
  );
}

function referenceEdge(
  pass: ReferencePass,
  node:
    | ts.Identifier
    | ts.PropertyAccessExpression
    | ts.ElementAccessExpression,
) {
  const { obs, file, referencePairs } = pass;
  const property =
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
  const symbol = symbolAt(obs, node);
  let declarations = symbol?.declarations ?? [];
  if (property)
    declarations = declarations.flatMap((d) =>
      ts.isEnumMember(d) ? [d.parent] : [d],
    );
  let ids = [
    ...new Set(
      declarations
        .map((d) => obs.nodeIds.get(d))
        .filter(
          (id): id is string =>
            !!id &&
            pass.referenceIds.has(id) &&
            (!property ||
              stableReceiver(obs, node.expression) ||
              (node.expression.kind === ts.SyntaxKind.ThisKeyword &&
                declarations.some(ts.isPropertyDeclaration)) ||
              (!!symbolAt(obs, node.expression)?.declarations?.some(
                ts.isClassDeclaration,
              ) &&
                declarations.some(
                  (d) =>
                    ts.isPropertyDeclaration(d) &&
                    d.modifiers?.some(
                      (m) => m.kind === ts.SyntaxKind.StaticKeyword,
                    ),
                ))),
        ),
    ),
  ];
  if (property && !ids.length)
    ids = [
      ...new Set(
        (symbolAt(obs, node.expression)?.declarations ?? [])
          .map((d) => obs.nodeIds.get(d))
          .filter((id): id is string => !!id && obs.bindingIds.has(id)),
      ),
    ];
  const imported =
    ids.length === 0
      ? property
        ? (importedTarget(obs, node) ?? importedTarget(obs, node.expression))
        : !symbol?.declarations?.length
          ? importedTarget(obs, node)
          : undefined
      : undefined;
  const owner = obs.owners.get(node);
  const importPair = imported
    ? owner + "\0" + imported.file + "\0" + imported.name
    : undefined;
  if (imported && importPair && !referencePairs.has(importPair)) {
    referencePairs.add(importPair);
    obs.edges.push({
      from: owner!,
      to: null,
      targetName: targetLabel(obs, node, file),
      kind: "references",
      resolution: "unresolved",
      targetKind: "unknown",
      span: span(node, file),
      importTarget: imported,
    });
  }
  const pair = owner + "\0" + ids[0];
  if (ids.length === 1 && ids[0] !== owner && !referencePairs.has(pair)) {
    referencePairs.add(pair);
    obs.edges.push({
      from: owner!,
      to: ids[0]!,
      targetName: targetLabel(obs, node, file),
      kind: "references",
      resolution: "resolved",
      targetKind: "project",
      span: span(node, file),
    });
  }
}

function importEdge(
  obs: TsObservation,
  file: ts.SourceFile,
  node: ts.ImportDeclaration,
  specifier: ts.StringLiteral,
) {
  const resolved = resolveModule(obs, specifier.text, file.fileName);
  const to = resolved
    ? (obs.nodeIds.get(obs.virtual.get(resolved.resolvedFileName)!) ?? null)
    : null;
  obs.edges.push({
    from: obs.nodeIds.get(file)!,
    to,
    targetName: specifier.text,
    kind: "imports",
    ...(!to && resolved
      ? {
          importTarget: {
            file: resolved.resolvedFileName.slice(1),
            name: "*module*",
          },
        }
      : {}),
    resolution: to ? "resolved" : "unresolved",
    targetKind: to
      ? "project"
      : specifier.text.startsWith(".")
        ? "unknown"
        : "external-package",
    span: span(node, file),
  });
}

/** Adds call, type, reference and import edges for every observed file. */
export function observeReferences(
  obs: TsObservation,
  initializerBindings: Map<ts.Node, string[]>,
) {
  const referenceIds = new Set(
    obs.nodes
      .filter((n) =>
        ["binding", "function", "method", "class"].includes(n.kind),
      )
      .map((n) => n.id),
  );
  const referencePairs = new Set<string>();
  for (const file of obs.virtual.values()) {
    if (obs.declarationFailures.has(file.fileName)) continue;
    const pass: ReferencePass = {
      obs,
      file,
      referenceIds,
      referencePairs,
      initializerBindings,
    };
    const visit = (node: ts.Node) => {
      checkBudget(obs);
      if (
        ts.isCallExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isTypeReferenceNode(node)
      )
        callOrTypeEdge(pass, node);
      else if (isValueReference(node))
        referenceEdge(
          pass,
          node as
            | ts.Identifier
            | ts.PropertyAccessExpression
            | ts.ElementAccessExpression,
        );
      else if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        importEdge(obs, file, node, node.moduleSpecifier);
      ts.forEachChild(node, visit);
    };
    beginFile(obs, file);
    const firstEdge = obs.edges.length;
    try {
      visit(file);
    } catch (error) {
      rethrowUnlessBudget(obs, error);
      obs.edges.splice(firstEdge);
      obs.relationshipFailures.add(file.fileName);
      budgetDiagnostic(obs, file, "relationships");
    }
  }
}
