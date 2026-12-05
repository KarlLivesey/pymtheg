// SPDX-License-Identifier: MIT
import type { ObservedGraph } from "./schema.js";

type Escape = NonNullable<ObservedGraph["escapedImports"]>[number];
type Write = NonNullable<ObservedGraph["importedWrites"]>[number];

/** Forward each part's imported writes and escapes through module-object and
 * member aliases, so every aliased file sees them. */
export function qualifiedImports(parts: readonly ObservedGraph[]) {
  const rawWrites = parts.flatMap((p) => p.importedWrites ?? []);
  const rawEscapes = [
    ...new Map(
      parts
        .flatMap((p) => p.escapedImports ?? [])
        .map((e) => [JSON.stringify(e), e]),
    ).values(),
  ];
  const moduleObjectAliases = [
    ...new Map(
      parts
        .flatMap((p) => p.moduleObjectAliases ?? [])
        .map((a) => [JSON.stringify(a), a]),
    ).values(),
  ];
  const aliasGraph = new Map<string, Set<string>>();
  for (const alias of moduleObjectAliases)
    for (const [a, b] of [
      [alias.file, alias.target],
      [alias.target, alias.file],
    ]) {
      const group = aliasGraph.get(a!) ?? new Set<string>();
      group.add(b!);
      aliasGraph.set(a!, group);
    }
  const moduleMemberAliases = [
    ...new Map(
      parts
        .flatMap((p) => p.moduleMemberAliases ?? [])
        .map((a) => [JSON.stringify(a), a]),
    ).values(),
  ];
  const memberAliases = new Map<string, typeof moduleMemberAliases>();
  const memberAliasesByFile = new Map<string, typeof moduleMemberAliases>();
  for (const alias of moduleMemberAliases) {
    const key = alias.file + "\0" + alias.name,
      group = memberAliases.get(key) ?? [];
    group.push(alias);
    memberAliases.set(key, group);
    const fileGroup = memberAliasesByFile.get(alias.file) ?? [];
    fileGroup.push(alias);
    memberAliasesByFile.set(alias.file, fileGroup);
  }
  const importedWrites: Write[] = [],
    escapedImports: Escape[] = [];
  const commonjsFiles = new Set(parts.flatMap((p) => p.commonjsFiles ?? []));
  const queue: (Escape | Write)[] = [...rawWrites, ...rawEscapes],
    qualifiers = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    let entry = queue[i]!;
    if (
      entry.name === "default" &&
      entry.memberObject &&
      commonjsFiles.has(entry.file)
    ) {
      const rest = { ...entry };
      delete rest.memberObject;
      entry = { ...rest, name: "*", moduleObject: true };
    }
    const key = JSON.stringify(entry);
    if (qualifiers.has(key)) continue;
    qualifiers.add(key);
    if ("writer" in entry) importedWrites.push(entry);
    else escapedImports.push(entry);
    for (const file of aliasGraph.get(entry.file) ?? [])
      queue.push({ ...entry, file });
    const forwards = entry.moduleObject
      ? memberAliasesByFile.get(entry.file)
      : [
          ...(entry.memberObject
            ? (memberAliases.get(entry.file + "\0" + entry.name) ?? [])
            : []),
          ...(memberAliases.get(entry.file + "\0*") ?? []),
        ];
    for (const alias of forwards ?? []) {
      const other = { ...entry };
      delete other.moduleObject;
      delete other.memberObject;
      queue.push({
        ...other,
        file: alias.target,
        name: alias.targetName ?? "*",
        ...(alias.targetName === undefined
          ? { moduleObject: true as const }
          : { memberObject: true as const }),
      });
    }
  }
  return {
    importedWrites,
    escapedImports,
    moduleObjectAliases,
    moduleMemberAliases,
    commonjsFiles,
  };
}
