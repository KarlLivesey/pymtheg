// SPDX-License-Identifier: MIT
import { hash } from "../shared/identity.js";
import {
  readObservedGraph,
  type ObservedGraph,
  type ObservedSource,
} from "./schema.js";
import { qualifiedImports } from "./partitions-imports.js";
import { writtenDeclarations } from "./partitions-written.js";

/** Whole files stay together; each parse context has a deterministic byte bound. */
export function partitionSources(
  files: readonly ObservedSource[],
  maximumBytes = 3 * 1024 * 1024,
): ObservedSource[][] {
  const batches: ObservedSource[][] = [];
  let current: ObservedSource[] = [],
    bytes = 0;
  for (const file of [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )) {
    const size = Buffer.byteLength(file.text);
    if (current.length && bytes + size > maximumBytes) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(file);
    bytes += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Union declarations without inventing symbol resolution between parse contexts. */
export function combinePartitions(
  parts: readonly ObservedGraph[],
): ObservedGraph {
  return qualifyGraphs(parts, true);
}

/** Qualify full-parser targets with provenance; never recover extra targets. */
export function qualifyObservation(graph: ObservedGraph): ObservedGraph {
  return qualifyGraphs([graph], false);
}

function qualifyGraphs(
  parts: readonly ObservedGraph[],
  partitioned: boolean,
): ObservedGraph {
  if (!parts.length) throw Error("No code partitions were captured.");
  const first = parts[0]!;
  const originIndependentTargets = new Set(
    parts.flatMap((p) => p.originIndependentTargets ?? []),
  );
  const requireOriginsIncomplete = parts.some(
    (p) => p.requireOriginsIncomplete,
  );
  if (
    parts.some(
      (part) =>
        part.projectId !== first.projectId ||
        JSON.stringify(part.version) !== JSON.stringify(first.version),
    )
  )
    throw Error(
      "Code partitions must belong to one captured project and version.",
    );
  const files = parts.flatMap((p) => p.files);
  if (new Set(files.map((f) => f.path)).size !== files.length)
    throw Error("Code partitions overlap; no source replacement was inferred.");
  const nodes = parts.flatMap((p) => p.nodes);
  const key = (node: ObservedGraph["nodes"][number]) =>
    node.kind === "method" ? "method:" + node.qualifiedName : node.name;
  const scopes = new Map<string, Set<number>>();
  for (const [index, part] of parts.entries())
    for (const node of part.nodes) {
      if (node.kind === "module" || node.moduleScoped) continue;
      const owners = scopes.get(key(node)) ?? new Set<number>();
      owners.add(index);
      scopes.set(key(node), owners);
    }
  const ambiguous = new Set(
    nodes
      .filter(
        (node) => !node.moduleScoped && (scopes.get(key(node))?.size ?? 0) > 1,
      )
      .map((node) => node.id),
  );
  const exported = parts.flatMap((p) => p.exports ?? []);
  const exportTargets = new Map(
    exported.map((e) => [e.file + "\0" + e.name, e]),
  );
  const exportsByFile = new Map<string, typeof exported>();
  for (const entry of exported) {
    const group = exportsByFile.get(entry.file) ?? [];
    group.push(entry);
    exportsByFile.set(entry.file, group);
  }
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const independentCall = (edge: ObservedGraph["edges"][number]) =>
    !!edge.to &&
    originIndependentTargets.has(edge.to) &&
    nodeMap.get(edge.to)?.span.file === edge.span.file &&
    nodeMap.get(edge.to)?.name === edge.targetName;

  const {
    importedWrites,
    escapedImports,
    moduleObjectAliases,
    moduleMemberAliases,
    commonjsFiles,
  } = qualifiedImports(parts);
  const opaqueExportFiles = [
    ...new Set(parts.flatMap((p) => p.opaqueExportFiles ?? [])),
  ];
  const inheritanceOrigins = parts.flatMap((p) => p.inheritanceOrigins ?? []);
  const inheritanceForwards = parts.flatMap((p) => p.inheritanceForwards ?? []);
  const { written, unstableConstructors, writerEdges } = writtenDeclarations({
    parts,
    nodes,
    nodeMap,
    exported,
    exportTargets,
    exportsByFile,
    importedWrites,
    escapedImports,
    moduleMemberAliases,
    opaqueExportFiles,
    inheritanceOrigins,
    inheritanceForwards,
  });
  const referencePairs = new Set<string>();
  const edges = parts
    .flatMap((p) => p.edges)
    .map((edge) =>
      edge.kind !== "contains" &&
      edge.to &&
      (ambiguous.has(edge.to) ||
        (edge.kind === "calls" &&
          written.has(edge.to) &&
          !independentCall(edge) &&
          (nodeMap.get(edge.to)?.kind !== "class" ||
            unstableConstructors.has(edge.to))))
        ? {
            ...edge,
            to: null,
            resolution: "unresolved" as const,
            targetKind: "unknown" as const,
          }
        : edge,
    )
    .map((edge) => {
      if (!partitioned || edge.to || !edge.importTarget) return edge;
      const imported = edge.importTarget;
      const exported = exportTargets.get(imported.file + "\0" + imported.name);
      if (
        edge.kind === "calls" &&
        ((exported?.mutable && exported.callableMutable !== false) ||
          (exported &&
            written.has(exported.nodeId) &&
            (nodeMap.get(exported.nodeId)?.kind !== "class" ||
              unstableConstructors.has(exported.nodeId))))
      )
        return edge;
      const id =
        edge.kind === "imports" ? `file:${imported.file}` : exported?.nodeId;
      const node = id ? nodeMap.get(id) : undefined;
      if (
        !node ||
        (node.kind === "module" && edge.kind !== "imports") ||
        (edge.kind === "calls" &&
          !["function", "class", "method"].includes(node.kind))
      )
        return edge;
      return {
        ...edge,
        to: node.id,
        resolution: "resolved" as const,
        targetKind: "project" as const,
      };
    })
    .map((edge) =>
      requireOriginsIncomplete &&
      edge.kind === "calls" &&
      edge.to &&
      !independentCall(edge)
        ? {
            ...edge,
            to: null,
            resolution: "unresolved" as const,
            targetKind: "unknown" as const,
          }
        : edge,
    )
    .filter((edge) => {
      if (edge.kind !== "references" || !edge.to) return true;
      const pair = edge.from + "\0" + edge.to;
      if (referencePairs.has(pair)) return false;
      referencePairs.add(pair);
      return true;
    });
  const writerPairs = new Set(
    edges
      .filter((e) => e.kind === "written-by")
      .map((e) => e.from + "\0" + e.to),
  );
  for (const edge of writerEdges) {
    const pair = edge.from + "\0" + edge.to;
    if (!writerPairs.has(pair)) {
      writerPairs.add(pair);
      edges.push(edge);
    }
  }
  if (files.length > 10000 || nodes.length > 100000 || edges.length > 1000000)
    throw Error(
      `Combined code capture has ${files.length} files, ${nodes.length} declarations and ${edges.length} relationships; limits are 10,000 / 100,000 / 1,000,000. Narrow the source selection; prior versions are preserved.`,
    );
  return readObservedGraph({
    schema: first.schema,
    snapshotId: partitioned
      ? hash(
          JSON.stringify({
            reader: "typescript-ast-partitioned/v15",
            parts: parts.map((p) => p.snapshotId),
          }),
        )
      : hash(
          JSON.stringify({ reader: first.reader, qualified: first.snapshotId }),
        ),
    projectId: first.projectId,
    version: first.version,
    reader: partitioned
      ? { id: "typescript-ast-partitioned/v15", version: first.reader.version }
      : first.reader,
    ...(first.dependencyModel &&
    parts.every((p) => p.dependencyModel === first.dependencyModel)
      ? { dependencyModel: first.dependencyModel }
      : {}),
    exports: exported,
    importedWrites,
    escapedImports,
    moduleObjectAliases,
    moduleMemberAliases,
    inheritanceOrigins,
    inheritanceForwards,
    commonjsFiles: [...commonjsFiles],
    opaqueExportFiles,
    originIndependentTargets: [...originIndependentTargets],
    ...(requireOriginsIncomplete
      ? { requireOriginsIncomplete: true as const }
      : {}),
    scope: {
      files: files.map((f) => f.path),
      discoveryComplete: parts.every((p) => p.scope.discoveryComplete),
    },
    files,
    nodes,
    edges,
    diagnostics: parts.flatMap((p) => p.diagnostics),
    coverage: {
      declarations: parts.every((p) => p.coverage.declarations === "complete")
        ? "complete"
        : "partial",
      relationships:
        partitioned ||
        first.coverage.relationships === "partial" ||
        edges.some((e) => e.resolution === "unresolved")
          ? "partial"
          : "complete",
    },
    completeness:
      partitioned ||
      first.completeness === "partial" ||
      edges.some((e) => e.resolution === "unresolved")
        ? "partial"
        : "complete",
    limitations: [
      ...(partitioned
        ? [
            `One combined code version contains ${parts.length} bounded parse partitions. All captured declarations share this graph; only explicit static module imports can be resolved across partitions; other cross-partition relationships remain unknown. Names declared in multiple partitions stay unresolved, including locally unique ambient declarations. A missing cross-partition edge is not evidence of no dependency.`,
          ]
        : []),
      ...(requireOriginsIncomplete
        ? [
            "Require-origin collection is incomplete; namespace and imported-call uncertainty applies across this observation. Direct same-file lexical callable identities remain independently known.",
          ]
        : []),
      ...new Set(parts.flatMap((p) => p.limitations)),
    ],
    staleFiles: [...new Set(parts.flatMap((p) => p.staleFiles))],
  });
}
