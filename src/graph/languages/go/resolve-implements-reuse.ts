// SPDX-License-Identifier: MIT
// C-56c: the implements decisions made again only where an edit can change
// them. A type/interface pair's decision reads the method sets and
// signatures of the type and the interface, which come from declarations
// in their packages and in the packages those import, transitively (Go
// names another package's types only through an import); dependency and
// standard-library facts change only with the contexts, which are in the
// key's global part. The one project-wide fact a pair reads is whether an
// unexported interface method can be carried out of the project
// (`hiddenCarrier`), decided again per key below.
import type { GraphSymbol } from "../../types.js";
import { TYPE_KINDS } from "./model.js";
import type { ImplementsDecisions } from "./resolve-implements.js";
import { directoryOf, directoryOfImport } from "./gomod.js";
import { hiddenCarrier } from "./resolve-reach.js";
import { memoSet } from "./resolve-memo.js";
import { pkgOf } from "./resolve-scope.js";
import type { GoResolver } from "./resolve.js";

/** What a build keeps so that the next can make its decisions again. */
export interface ImplementsReuse {
  /** The key's facts other than the Go files (contexts, directories). */
  global: string;
  /** Each Go file's key part and directory. */
  files: [path: string, part: string, directory: string][];
  /** Each package's directory, whether it is lossy, the packages its files
   * import, and every directory an import may name (`importGraph`). */
  packages: [
    key: string,
    directory: string,
    lossy: boolean,
    imports: string[],
    directories: string[],
  ][];
  /** Each hidden-method key asked (package, name): its carrier, null for
   * none, or `CUT` when a lookup was cut on the way. */
  hidden: [key: string, carrier: string | null][];
}

/** A hidden-method answer that met a lookup cut: not known. */
const CUT = "\u0000cut";

/** The previous decisions, as far as they still stand for this build. */
export interface Previous {
  possible: Set<string>;
  implementers: Map<string, ImplementsDecisions["implementers"][number]>;
  hidden: Map<string, string | null>;
  /** A symbol whose package may read an edited declaration. */
  dirty: (symbol: GraphSymbol) => boolean;
  /** The type symbols that are dirty: the only new carriers possible. */
  dirtyTypes: GraphSymbol[];
}

export const pairKey = (type: string, iface: string) => `${type}\u0000${iface}`;
export const hiddenKey = (pkgKey: string, name: string) =>
  `${pkgKey}\u0000${name}`;

/**
 * Each package's directory, lossiness, directly imported packages, and the
 * directories its imports may name as written (`directoryOfImport`),
 * whether a package was found there or not: an import of a directory with
 * no file, or only failed files, gains a package when one is written.
 */
export function importGraph(r: GoResolver): ImplementsReuse["packages"] {
  const graph: ImplementsReuse["packages"] = [];
  for (const pkg of [...r.pkgs.values(), ...r.failedOnly.values()]) {
    const imports = new Set<string>();
    const directories = new Set<string>();
    for (const path of pkg.files) {
      const info = r.files.get(path);
      if (!info) continue;
      for (const entry of [...info.imports.values(), ...info.dots]) {
        for (const target of entry.reach) imports.add(target.key);
        for (const named of directoryOfImport(
          r.layout,
          info.directory,
          entry.path,
        ).directories)
          directories.add(named);
      }
    }
    graph.push([
      pkg.key,
      pkg.directory,
      r.lossyPackages.has(pkg.key),
      [...imports].sort(),
      [...directories].sort(),
    ]);
  }
  return graph;
}

/**
 * What the previous decisions say for this build, or undefined when they
 * cannot be used (a fact outside the Go files changed). An edited file
 * (added, removed, or its part changed: its package, imports,
 * declarations, build constraints or status) edits every package of its
 * directory, before and now, whatever package it names or failed to. A
 * package is dirty when it is edited, when it imports a dirty package in
 * the previous or the current import graph, or when it is lossy (it may
 * import any package) and anything was edited.
 */
export function previousFor(
  r: GoResolver,
  decisions: ImplementsDecisions,
  reuse: ImplementsReuse,
  global: string,
  files: readonly (readonly [string, string])[],
): Previous | undefined {
  if (reuse.global !== global) return undefined;
  const before = new Map(
    reuse.files.map(([path, part, directory]) => [path, { part, directory }]),
  );
  const editedDirectories = new Set<string>();
  const now = new Set<string>();
  for (const [path, part] of files) {
    now.add(path);
    const old = before.get(path);
    if (old?.part === part) continue;
    editedDirectories.add(directoryOf(path));
    if (old) editedDirectories.add(old.directory);
  }
  for (const [path, { directory }] of before)
    if (!now.has(path)) editedDirectories.add(directory);
  // Both graphs, reversed: who imports each package, and who imports a
  // path naming each directory.
  const importers = new Map<string, Set<string>>();
  const directoryImporters = new Map<string, Set<string>>();
  const packageDirectory = new Map<string, string>();
  const add = (map: Map<string, Set<string>>, at: string, key: string) => {
    let set = map.get(at);
    if (!set) map.set(at, (set = new Set()));
    set.add(key);
  };
  const dirtyPackages = new Set<string>();
  const queue: string[] = [];
  const mark = (key: string) => {
    if (dirtyPackages.has(key)) return;
    dirtyPackages.add(key);
    queue.push(key);
  };
  const graphs = [...reuse.packages, ...importGraph(r)];
  for (const [key, directory, , imports, named] of graphs) {
    packageDirectory.set(key, directory);
    for (const target of imports) add(importers, target, key);
    for (const at of named ?? []) add(directoryImporters, at, key);
  }
  for (const [key, directory, lossy] of graphs)
    if (
      editedDirectories.has(directory) ||
      (lossy && editedDirectories.size > 0)
    )
      mark(key);
  // An edited directory reaches its importers even with no package there.
  for (const directory of editedDirectories)
    for (const importer of directoryImporters.get(directory) ?? [])
      mark(importer);
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    for (const importer of importers.get(key) ?? []) mark(importer);
    const directory = packageDirectory.get(key);
    if (directory !== undefined)
      for (const importer of directoryImporters.get(directory) ?? [])
        mark(importer);
  }
  const dirty = (symbol: GraphSymbol) => {
    const pkg = pkgOf(r, symbol);
    return !pkg || dirtyPackages.has(pkg.key);
  };
  const dirtyTypes = [...r.symbolsById.values()].filter(
    (symbol) => TYPE_KINDS.has(symbol.kind) && dirty(symbol),
  );
  return {
    possible: new Set(
      decisions.possible.map(([type, iface]) => pairKey(type, iface)),
    ),
    implementers: new Map(
      decisions.implementers.map((entry) => [
        pairKey(entry[0], entry[1]),
        entry,
      ]),
    ),
    hidden: new Map(reuse.hidden),
    dirty,
    dirtyTypes,
  };
}

/**
 * The carriers of hidden methods, asked once per key: from the previous
 * answer where it stands (a carrier still in a clean package; no carrier,
 * and none among the dirty types), else from every type. An answer that
 * met a lookup cut is not kept, and counts as changed.
 */
export function hiddenAnswers(r: GoResolver, previous: Previous | undefined) {
  const answers = new Map<string, string | null>();
  const cut = new Set<string>();
  const carrier = (name: string, pkgKey: string): string | null => {
    const key = hiddenKey(pkgKey, name);
    const known = answers.get(key);
    if (known !== undefined) return known;
    const before = previous?.hidden.get(key);
    const cutoffs = r.cutoffs;
    let found: string | null | undefined;
    if (before === null)
      found = hiddenCarrier(r, name, pkgKey, previous!.dirtyTypes)?.id ?? null;
    else if (before !== undefined && before !== CUT) {
      const type = r.symbolsById.get(before);
      if (type && !previous!.dirty(type)) found = before;
    }
    if (found === undefined) found = hiddenCarrier(r, name, pkgKey)?.id ?? null;
    // Kept, as `hiddenReachable` keeps its answer, only when no lookup was
    // cut on the way.
    if (r.cutoffs === cutoffs) {
      answers.set(key, found);
      memoSet(r.hiddenMemo, key, found !== null);
    } else cut.add(key);
    return found;
  };
  /** Whether a key the previous decisions read may now answer otherwise. */
  const changed = (name: string, pkgKey: string) => {
    const key = hiddenKey(pkgKey, name);
    const before = previous?.hidden.get(key);
    if (before === undefined) return false;
    const now = carrier(name, pkgKey);
    return (
      before === CUT || cut.has(key) || (before === null) !== (now === null)
    );
  };
  /** What the next build keeps: every answer, and the keys cut. */
  const kept = (): [string, string | null][] => [
    ...answers,
    ...[...cut]
      .filter((key) => !answers.has(key))
      .map((key) => [key, CUT] as [string, string]),
  ];
  return { answers, carrier, changed, kept };
}
