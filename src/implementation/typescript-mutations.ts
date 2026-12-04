// SPDX-License-Identifier: MIT
// Runs the shared code-mutation analysis over the observed project and turns
// its writes and escapes into export ambiguity and imported-object facts.
import ts from "typescript";
import { type ObservedGraph } from "./schema.js";
import { codeMutations } from "./mutations.js";
import { importedTarget } from "./typescript-import-targets.js";
import {
  beginFile,
  budgetDiagnostic,
  checkBudget,
  rethrowUnlessBudget,
  type EscapeSite,
  type MutationWrite,
  type TsObservation,
} from "./typescript-observation.js";
import {
  requireOrigins,
  requiredEscapes,
  requiredWrites,
} from "./typescript-origins.js";
import {
  commonjsName,
  dynamicImportTarget,
  sourceModule,
  span,
  symbolAt,
  unwrap,
} from "./typescript-syntax.js";

export interface Mutations {
  writes: MutationWrite[];
  escapes: EscapeSite[];
}

// Uncertainty belongs to the shared object, not just the file that exposed it.
// Traverse shared module objects in both directions so direct consumers of any
// alias are qualified too, independent of file/capture order.
function escapeModuleObjects(obs: TsObservation, pending: string[]) {
  while (pending.length) {
    const file = pending.pop()!;
    if (obs.escapedModuleObjects.has(file)) continue;
    obs.escapedModuleObjects.add(file);
    const captured = obs.virtual.get(file);
    if (captured) obs.ambiguousExports.add(captured);
    pending.push(...(obs.exportObjectAliases.get(file) ?? []));
  }
}

function unboundThis(
  obs: TsObservation,
  dynamicThis: WeakMap<ts.Node, boolean>,
  node: ts.Node,
): boolean {
  if (dynamicThis.has(node)) return dynamicThis.get(node)!;
  const fn = ts.isFunctionLike(node)
    ? node
    : "initializer" in node &&
        node.initializer &&
        typeof node.initializer === "object" &&
        "kind" in node.initializer &&
        ts.isFunctionLike(node.initializer as ts.Node)
      ? (node.initializer as ts.FunctionLikeDeclaration)
      : undefined;
  if (
    !fn ||
    ts.isMethodDeclaration(fn) ||
    ts.isGetAccessorDeclaration(fn) ||
    ts.isSetAccessorDeclaration(fn)
  )
    return false;
  if (
    (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) &&
    ts.isPropertyAssignment(fn.parent)
  )
    return false;
  let found = false;
  function visit(child: ts.Node) {
    checkBudget(obs);
    if (found) return;
    if (child !== fn && ts.isFunctionLike(child) && !ts.isArrowFunction(child))
      return;
    if (child.kind === ts.SyntaxKind.ThisKeyword) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  }
  visit(fn);
  dynamicThis.set(node, found);
  return found;
}

function declarationValues(obs: TsObservation, d: ts.Declaration): ts.Node[] {
  return !obs.virtual.has(d.getSourceFile().fileName)
    ? []
    : ts.isExportAssignment(d)
      ? [d]
      : "name" in d && d.name
        ? [d.name as ts.Node]
        : ts.isClassDeclaration(d) || ts.isFunctionDeclaration(d)
          ? [d]
          : [];
}

function isScalar(obs: TsObservation, node: ts.Node) {
  const scalar = (t: ts.Type): boolean =>
    t.isUnion()
      ? t.types.every(scalar)
      : !!(
          t.flags &
          (ts.TypeFlags.StringLike |
            ts.TypeFlags.NumberLike |
            ts.TypeFlags.BigIntLike |
            ts.TypeFlags.BooleanLike |
            ts.TypeFlags.Null |
            ts.TypeFlags.Undefined |
            ts.TypeFlags.Void |
            ts.TypeFlags.Never)
        );
  return scalar(obs.checker.getTypeAtLocation(node));
}

function capturedCallable(
  obs: TsObservation,
  dynamicThis: WeakMap<ts.Node, boolean>,
  node: ts.Node,
) {
  const seen = new Set<ts.Symbol>();
  const captured = (e: ts.Node): boolean => {
    const s = symbolAt(obs, e);
    if (!s || seen.has(s)) return false;
    seen.add(s);
    return !!s.declarations?.some((d) => {
      const id = obs.nodeIds.get(d);
      if (id && obs.implemented.has(id) && !obs.bindingIds.has(id))
        return !unboundThis(obs, dynamicThis, d);
      return (
        (ts.isPropertyAccessExpression(d) || ts.isElementAccessExpression(d)) &&
        ts.isBinaryExpression(d.parent) &&
        commonjsName(d, unwrap(d.parent.right), true) !== null &&
        captured(d.parent.right)
      );
    });
  };
  return captured(node);
}

function containedValues(obs: TsObservation, node: ts.Node) {
  const checker = obs.checker;
  const dynamic = dynamicImportTarget(obs, node);
  if (dynamic) {
    const file = obs.virtual.get(dynamic),
      module = file && checker.getSymbolAtLocation(file);
    return (module ? checker.getExportsOfModule(module) : []).flatMap(
      (member) => {
        const value =
          member.flags & ts.SymbolFlags.Alias
            ? checker.getAliasedSymbol(member)
            : member;
        return value.flags & ts.SymbolFlags.Value
          ? (value.declarations ?? []).flatMap((d) => declarationValues(obs, d))
          : [];
      },
    );
  }
  const type = checker.getTypeAtLocation(node),
    symbol = type.getSymbol() ?? symbolAt(obs, node);
  if (
    !symbol?.declarations?.some(
      (d) => ts.isSourceFile(d) || ts.isModuleDeclaration(d),
    )
  )
    return [];
  return type.getProperties().flatMap((member) => {
    let value = member;
    if (value.flags & ts.SymbolFlags.Alias)
      value = checker.getAliasedSymbol(value);
    if (!(value.flags & ts.SymbolFlags.Value)) return [];
    return (value.declarations ?? []).flatMap((d) => declarationValues(obs, d));
  });
}

/** Marks files whose exports a write or escape site makes ambiguous. */
function qualifyExports(obs: TsObservation, mutations: Mutations) {
  for (const site of mutations.escapes)
    if (
      (ts.isIdentifier(site.target) &&
        ["exports", "module"].includes(site.target.text)) ||
      commonjsName(site.target, site.target, true) !== null
    )
      obs.ambiguousExports.add(site.target.getSourceFile());
  for (const write of mutations.writes)
    for (const target of requiredWrites(obs, write)) {
      const file = obs.virtual.get("/" + target.file);
      if (file) obs.ambiguousExports.add(file);
    }
  for (const site of mutations.escapes) {
    for (const target of requiredEscapes(obs, site)) {
      const file = obs.virtual.get("/" + target.file);
      if (
        file &&
        (target.moduleObject ||
          (file.isDeclarationFile &&
            target.memberObject &&
            sourceModule(obs, file) &&
            obs.checker
              .getExportsOfModule(sourceModule(obs, file)!)
              .some(
                (e) =>
                  e.name === target.name &&
                  e.declarations?.some(ts.isClassDeclaration),
              )))
      )
        obs.ambiguousExports.add(file);
    }
    const imported = importedTarget(obs, site.target, true);
    const file =
      imported?.name === "*" ? obs.virtual.get("/" + imported.file) : undefined;
    if (file && obs.exportWrites.has(file)) obs.ambiguousExports.add(file);
  }
  // Reflective writes and passing module.exports to a helper must qualify
  // direct consumers of any alias too.
  escapeModuleObjects(
    obs,
    [...obs.ambiguousExports]
      .map((file) => file.fileName)
      .filter((file) => obs.exportObjectAliases.has(file)),
  );
}

/** Collects binding writes and escapes; a budget stop leaves them incomplete. */
export function analyseMutations(obs: TsObservation): Mutations {
  // A member write through module.exports can mutate the whole-module object
  // imported from another file.
  escapeModuleObjects(
    obs,
    [...obs.exportObjectWrites].filter((file) =>
      obs.forwardedModuleObjects.has(file),
    ),
  );
  let result: Mutations = { writes: [], escapes: [] };
  // Missing declarations cannot supply complete cross-file mutation provenance.
  if (obs.declarationFailures.size) obs.originsComplete = false;
  const mutationVisits = new Map<ts.SourceFile, number>();
  const dynamicThis = new WeakMap<ts.Node, boolean>();
  let mutationFile: ts.SourceFile | undefined;
  try {
    const mutations = codeMutations(
      [...obs.virtual.values()].filter(
        (f) => !obs.declarationFailures.has(f.fileName),
      ),
      (node) => symbolAt(obs, node),
      obs.mutated,
      obs.escaped,
      obs.owners,
      (node) => isScalar(obs, node),
      (node) => capturedCallable(obs, dynamicThis, node),
      (node) => containedValues(obs, node),
      (node) => {
        const origins = requireOrigins(obs, node);
        return origins.length > 0 && origins.every((o) => o.name === undefined);
      },
      (file) => {
        beginFile(obs, file);
        obs.budget.fileVisits = mutationVisits.get(file) ?? 0;
        mutationFile = file;
      },
      () => {
        checkBudget(obs);
        if (mutationFile)
          mutationVisits.set(mutationFile, obs.budget.fileVisits);
      },
    );
    result = mutations;
    qualifyExports(obs, mutations);
  } catch (error) {
    rethrowUnlessBudget(obs, error);
    obs.mutationComplete = false;
    for (const file of obs.virtual.values()) {
      obs.relationshipFailures.add(file.fileName);
      budgetDiagnostic(obs, file, "mutation analysis");
    }
  }
  return result;
}

/** Imported objects that captured code writes to or lets escape. */
export function importedObjectFacts(
  obs: TsObservation,
  mutations: Mutations,
  writeOwners: Map<MutationWrite, string>,
): {
  importedWrites: NonNullable<ObservedGraph["importedWrites"]>;
  escapedImports: NonNullable<ObservedGraph["escapedImports"]>;
} {
  const importedWrites = [
    ...new Map(
      mutations.writes.flatMap((write) => {
        const targets = requiredWrites(obs, write);
        const imported = write.target
          ? importedTarget(obs, write.target, true)
          : undefined;
        if (imported) targets.push(imported);
        const writer = writeOwners.get(write) ?? write.owner;
        if (!obs.retainedIds.has(writer)) return [];
        return targets.map((imported) => {
          const value = {
            ...imported,
            writer,
            span: span(write.site, write.site.getSourceFile()),
          };
          return [JSON.stringify(value), value] as const;
        });
      }),
    ).values(),
  ];
  const escapedImports = [
    ...new Map([
      ...mutations.escapes.flatMap((s) => {
        const targets = requiredEscapes(obs, s);
        const imported = importedTarget(obs, s.target, true);
        if (imported) targets.push(imported);
        return targets.map((value) => [JSON.stringify(value), value] as const);
      }),
      ...[...obs.escapedModuleObjects].map((file) => {
        const imported = {
          file: file.slice(1),
          name: "*",
          moduleObject: true as const,
        };
        return [JSON.stringify(imported), imported] as const;
      }),
    ]).values(),
  ];
  return { importedWrites, escapedImports };
}
