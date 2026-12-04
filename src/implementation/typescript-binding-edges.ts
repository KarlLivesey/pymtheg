// SPDX-License-Identifier: MIT
// Edges that follow from bindings rather than from call sites: binding writers,
// decorator applications and destructured initializers.
import ts from "typescript";
import { hash } from "../shared/identity.js";
import { importedTarget } from "./typescript-import-targets.js";
import { type Mutations } from "./typescript-mutations.js";
import {
  budgetDiagnostic,
  type MutationWrite,
  type TsObservation,
} from "./typescript-observation.js";
import { requiredWrites } from "./typescript-origins.js";
import { print, span, symbolAt } from "./typescript-syntax.js";

/**
 * Indexes the retained nodes and adds a writer node and `written-by` edge for
 * each binding write. Returns the writer that owns each write.
 */
export function bindingWriters(
  obs: TsObservation,
  mutations: Mutations,
): Map<MutationWrite, string> {
  const { nodes, edges, retainedIds, byId } = obs;
  for (const n of nodes) retainedIds.add(n.id);
  for (const n of nodes) byId.set(n.id, n);
  const writePairs = new Map<string, string>(),
    writeOrdinals = new Map<string, number>();
  const writeOwners = new Map<MutationWrite, string>();
  for (const write of mutations.writes) {
    const id = write.symbol?.declarations
      ?.map((d) => obs.nodeIds.get(d))
      .find((id) => !!id && obs.bindingIds.has(id) && retainedIds.has(id));
    const imported =
      requiredWrites(obs, write)[0] ??
      (write.target ? importedTarget(obs, write.target, true) : undefined);
    if ((!id && !imported) || !write.owner) continue;
    const identity = imported
      ? `import:${imported.file}:${imported.name}`
      : id!;
    const bindingName = imported ? imported.name : byId.get(id!)!.qualifiedName;
    const ownerNode = byId.get(write.owner);
    const key =
      identity +
      "\0" +
      write.owner +
      (ownerNode?.kind === "module" ? "\0" + write.site.pos : "");
    if (writePairs.has(key)) {
      writeOwners.set(write, writePairs.get(key)!);
      continue;
    }
    let writer = write.owner;
    if (ownerNode?.kind === "module") {
      if (nodes.length >= 99999 || edges.length >= 999999) {
        obs.mutationComplete = false;
        obs.relationshipFailures.add(write.site.getSourceFile().fileName);
        budgetDiagnostic(obs, write.site.getSourceFile(), "binding writers");
        break;
      }
      const ordinal = writeOrdinals.get(identity) ?? 0;
      writeOrdinals.set(identity, ordinal + 1);
      writer = `${write.site.getSourceFile().fileName.slice(1)}#binding-write:${hash(identity).slice(0, 16)}@${ordinal}`;
      const signature = `write ${bindingName}`;
      const node = {
        id: writer,
        name: signature,
        qualifiedName: signature + " " + (ordinal + 1),
        kind: "binding" as const,
        span: span(write.site, write.site.getSourceFile()),
        signature,
        declarationHash: hash(signature),
        body: "present" as const,
        bodyHash: hash(print(obs, write.site, write.site.getSourceFile())),
      };
      nodes.push(node);
      byId.set(writer, node);
      retainedIds.add(writer);
      obs.bindingIds.add(writer);
      const via = write.via ? obs.nodeIds.get(write.via) : undefined;
      if (via && retainedIds.has(via))
        edges.push({
          from: writer,
          to: via,
          targetName: byId.get(via)!.qualifiedName,
          kind: "references",
          resolution: "resolved",
          targetKind: "project",
          span: node.span,
        });
    }
    writePairs.set(key, writer);
    writeOwners.set(write, writer);
    if (id && writer !== id && retainedIds.has(writer))
      edges.push({
        from: id,
        to: writer,
        targetName: byId.get(writer)!.qualifiedName,
        kind: "written-by",
        resolution: "resolved",
        targetKind: "project",
        span: span(write.site, write.site.getSourceFile()),
      });
  }
  return writeOwners;
}

// Methods depend on the decorator application as well as their own source.
// Keep this edge even when dispatch is withheld; a decorator body change must
// be reviewable through exact retained source, including imported decorators.
export function decoratorEdges(obs: TsObservation) {
  const { retainedIds, byId } = obs;
  for (const [declaration, id] of obs.nodeIds) {
    if (
      !ts.isClassDeclaration(declaration) ||
      !(
        ts.getDecorators(declaration)?.length ||
        declaration.members.some(
          (member) =>
            ts.canHaveDecorators(member) && ts.getDecorators(member)?.length,
        )
      )
    )
      continue;
    for (const member of declaration.members) {
      const from = obs.nodeIds.get(member);
      if (from && retainedIds.has(from) && retainedIds.has(id))
        obs.edges.push({
          from,
          to: id,
          targetName: byId.get(id)!.qualifiedName,
          kind: "references",
          resolution: "resolved",
          targetKind: "project",
          span: span(declaration, declaration.getSourceFile()),
        });
      if (
        from &&
        retainedIds.has(from) &&
        ts.canHaveDecorators(member) &&
        ts.getDecorators(member)?.length
      )
        obs.edges.push({
          from: id,
          to: from,
          targetName: byId.get(from)!.qualifiedName,
          kind: "references",
          resolution: "resolved",
          targetKind: "project",
          span: span(member, member.getSourceFile()),
        });
    }
  }
}

/**
 * Links destructured bindings to their initializer's declarations. Returns the
 * bindings each initializer feeds, so references inside it reach them too.
 */
export function initializerBindings(
  obs: TsObservation,
): Map<ts.Node, string[]> {
  const { retainedIds, byId } = obs;
  const bindings = new Map<ts.Node, string[]>();
  for (const [declaration, id] of obs.nodeIds) {
    if (!ts.isBindingElement(declaration) || !obs.bindingIds.has(id)) continue;
    let root: ts.Node = declaration.parent;
    while (
      ts.isBindingElement(root) ||
      ts.isObjectBindingPattern(root) ||
      ts.isArrayBindingPattern(root)
    )
      root = root.parent;
    if (!ts.isVariableDeclaration(root) || !root.initializer) continue;
    const bound = bindings.get(root.initializer) ?? [];
    bound.push(id);
    bindings.set(root.initializer, bound);
    for (const source of symbolAt(obs, root.initializer)?.declarations ?? []) {
      const to = obs.nodeIds.get(source);
      if (to && retainedIds.has(to) && to !== id)
        obs.edges.push({
          from: id,
          to,
          targetName: byId.get(to)!.qualifiedName,
          kind: "references",
          resolution: "resolved",
          targetKind: "project",
          span: span(root.initializer, root.getSourceFile()),
        });
    }
  }
  return bindings;
}
