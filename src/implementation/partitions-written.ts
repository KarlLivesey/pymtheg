// SPDX-License-Identifier: MIT
import type { ObservedGraph } from "./schema.js";

type GraphNode = ObservedGraph["nodes"][number];
type ExportEntry = NonNullable<ObservedGraph["exports"]>[number];

export interface WrittenInputs {
  parts: readonly ObservedGraph[];
  nodes: readonly GraphNode[];
  nodeMap: ReadonlyMap<string, GraphNode>;
  exported: readonly ExportEntry[];
  exportTargets: ReadonlyMap<string, ExportEntry>;
  exportsByFile: ReadonlyMap<string, ExportEntry[]>;
  importedWrites: NonNullable<ObservedGraph["importedWrites"]>;
  escapedImports: NonNullable<ObservedGraph["escapedImports"]>;
  moduleMemberAliases: NonNullable<ObservedGraph["moduleMemberAliases"]>;
  opaqueExportFiles: readonly string[];
  inheritanceOrigins: NonNullable<ObservedGraph["inheritanceOrigins"]>;
  inheritanceForwards: NonNullable<ObservedGraph["inheritanceForwards"]>;
}

/** Declarations that imported writes, escapes or opaque exports may replace,
 * the constructors that are no longer stable, and the writer edges found. */
export function writtenDeclarations({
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
}: WrittenInputs) {
  const written = new Set<string>();
  const writeSpans = new Map<string, { start: number; end: number }[]>();
  for (const file of opaqueExportFiles) {
    const node = nodeMap.get("file:" + file);
    if (node) writeSpans.set(file, [node.span]);
  }
  const writerEdges: ObservedGraph["edges"] = [];
  const escapedRoots = new Set<string>();
  const unstableConstructors = new Set(
    exported
      .filter(
        (e) =>
          e.mutable &&
          e.callableMutable !== false &&
          nodeMap.get(e.nodeId)?.kind === "class",
      )
      .map((e) => e.nodeId),
  );
  const classesByFile = new Map<string, string[]>(),
    opaqueFiles = new Set<string>();
  for (const node of nodes)
    if (node.kind === "class") {
      const group = classesByFile.get(node.span.file) ?? [];
      group.push(node.id);
      classesByFile.set(node.span.file, group);
    }
  for (const file of opaqueExportFiles)
    for (const id of classesByFile.get(file) ?? [])
      unstableConstructors.add(id);
  function opaqueFile(file: string) {
    if (opaqueFiles.has(file)) return;
    opaqueFiles.add(file);
    escapedRoots.add(`file:${file}`);
    for (const id of classesByFile.get(file) ?? [])
      unstableConstructors.add(id);
    for (const entry of exportsByFile.get(file) ?? []) {
      if (nodeMap.get(entry.nodeId)?.kind === "module") {
        for (const node of nodes)
          if (node.span.file === file && node.kind === "method") {
            const spans = writeSpans.get(file) ?? [];
            spans.push(node.span);
            writeSpans.set(file, spans);
          }
      } else qualify(entry, true);
    }
  }
  function qualify(entry: ExportEntry, constructor = false) {
    const node = nodeMap.get(entry.nodeId);
    if (!node) return;
    if (node.kind === "module") {
      escapedRoots.add(node.id);
      for (const candidate of nodes)
        if (
          candidate.span.file === node.span.file &&
          candidate.kind === "method"
        ) {
          const spans = writeSpans.get(node.span.file) ?? [];
          spans.push(candidate.span);
          writeSpans.set(node.span.file, spans);
        }
      return;
    }
    if (constructor && node.kind === "class") unstableConstructors.add(node.id);
    escapedRoots.add(node.id);
    const spans = writeSpans.get(node.span.file) ?? [];
    spans.push(node.span);
    writeSpans.set(node.span.file, spans);
  }
  function entriesFor(file: string, name: string, object = false) {
    return (exportsByFile.get(file) ?? []).filter(
      (e) =>
        name === "*" ||
        e.name === name ||
        (object && e.name.startsWith(name + ".")),
    );
  }
  for (const write of importedWrites) {
    if (write.moduleObject) {
      opaqueFile(write.file);
      continue;
    }
    const writer = nodeMap.get(write.writer);
    if (!writer) continue;
    for (const entry of entriesFor(
      write.file,
      write.name,
      !!write.memberObject,
    )) {
      qualify(entry, true);
      const binding = nodeMap.get(entry.nodeId);
      if (!binding || binding.kind === "module") continue;
      writerEdges.push({
        from: binding.id,
        to: writer.id,
        targetName: writer.qualifiedName,
        kind: "written-by",
        resolution: "resolved",
        targetKind: "project",
        span: write.span,
      });
    }
  }
  for (const escaped of escapedImports) {
    if (escaped.moduleObject) {
      opaqueFile(escaped.file);
      continue;
    }
    for (const entry of entriesFor(
      escaped.file,
      escaped.name,
      !!escaped.memberObject,
    )) {
      const binding = nodeMap.get(entry.nodeId);
      if (binding?.kind !== "function")
        qualify(
          entry,
          escaped.name === "*" ||
            (!!escaped.memberObject &&
              binding?.kind === "class" &&
              /\.d\.[cm]?ts$/.test(binding.span.file)),
        );
    }
  }

  for (const entry of exported)
    if (entry.mutable && nodeMap.get(entry.nodeId)?.kind === "class")
      escapedRoots.add(entry.nodeId);
  const origins = new Map<string, string[]>();
  for (const part of parts)
    for (const edge of part.edges)
      if (edge.kind === "calls" && edge.to) {
        const group = origins.get(edge.from) ?? [];
        group.push(edge.to);
        origins.set(edge.from, group);
      }
  const inheritanceOwners = new Set(inheritanceOrigins.map((o) => o.owner));
  const classForwards = new Map<
    string,
    {
      file: string;
      name: string;
      target: string;
      targetName?: string | undefined;
      esm: boolean;
    }[]
  >();
  for (const [values, esm] of [
    [moduleMemberAliases, false],
    [inheritanceForwards, true],
  ] as const)
    for (const value of values) {
      const key = value.file + "\0" + value.name,
        group = classForwards.get(key) ?? [];
      group.push({ ...value, esm });
      classForwards.set(key, group);
    }
  const classTargetCache = new Map<string, Set<string>>();
  function classTargets(file: string, name: string) {
    const cacheKey = file + "\0" + name,
      cached = classTargetCache.get(cacheKey);
    if (cached) return cached;
    const found = new Set<string>(),
      queue = [{ file, name }],
      seen = new Set<string>();
    while (queue.length) {
      const ref = queue.pop()!,
        key = ref.file + "\0" + ref.name;
      if (seen.has(key)) continue;
      seen.add(key);
      const entries =
        ref.name === "*"
          ? (exportsByFile.get(ref.file) ?? [])
          : [exportTargets.get(key)].filter((e): e is ExportEntry => !!e);
      for (const entry of entries)
        if (
          nodeMap.get(entry.nodeId)?.kind === "class" ||
          inheritanceOwners.has(entry.nodeId)
        )
          found.add(entry.nodeId);
      for (const alias of [
        ...(classForwards.get(key) ?? []),
        ...(ref.name === "*"
          ? []
          : (classForwards.get(ref.file + "\0*") ?? [])),
      ])
        queue.push({
          file: alias.target,
          name: alias.targetName ?? (alias.esm ? ref.name : "*"),
        });
    }
    classTargetCache.set(cacheKey, found);
    return found;
  }
  // ES re-export provenance qualifies class chains only. It must not turn
  // unrelated function reads/exports into writes or opaque module escapes.
  for (const entry of [...escapedImports, ...importedWrites])
    for (const id of classTargets(
      entry.file,
      entry.moduleObject ? "*" : entry.name,
    ))
      escapedRoots.add(id);
  const bases = new Map<string, Set<string>>();
  for (const origin of inheritanceOrigins) {
    if (origin.uncertain) escapedRoots.add(origin.owner);
    const group = bases.get(origin.owner) ?? new Set<string>();
    if (origin.base) group.add(origin.base);
    if (origin.importTarget)
      for (const id of classTargets(
        origin.importTarget.file,
        origin.importTarget.name,
      ))
        group.add(id);
    if (group.size) bases.set(origin.owner, group);
  }
  const pending = [...escapedRoots],
    visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodeMap.get(id);
    if (!node) continue;
    for (const base of bases.get(id) ?? [])
      if (!visited.has(base)) pending.push(base);
    if (node.kind === "class") {
      const spans = writeSpans.get(node.span.file) ?? [];
      spans.push(node.span);
      writeSpans.set(node.span.file, spans);
    } else if (node.kind !== "module")
      for (const target of origins.get(id) ?? [])
        if (!visited.has(target)) pending.push(target);
  }
  for (const [file, spans] of writeSpans) {
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: typeof spans = [];
    for (const span of spans) {
      const previous = merged.at(-1);
      if (previous && span.start <= previous.end)
        previous.end = Math.max(previous.end, span.end);
      else merged.push({ ...span });
    }
    writeSpans.set(file, merged);
  }
  for (const node of nodes) {
    const spans = writeSpans.get(node.span.file);
    if (!spans) continue;
    let low = 0,
      high = spans.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (spans[mid]!.start <= node.span.start) low = mid + 1;
      else high = mid;
    }
    if (low && spans[low - 1]!.end >= node.span.end) written.add(node.id);
  }
  return { written, unstableConstructors, writerEdges };
}
