// SPDX-License-Identifier: MIT
import type { GraphSymbol, ResolutionContext } from "../../types.js";
import { directoryOf, importPathOf } from "./gomod.js";
import { type FileFact, TYPE_KINDS, type TypeTerm } from "./model.js";
import { conventionalName } from "./import-names.js";
import {
  type FileInfo,
  type ImportEntry,
  isTypeSymbol,
  type Pkg,
  unique,
} from "./resolver-types.js";
import { importTargets } from "./resolve-scope.js";
import type { GoResolver } from "./resolve.js";

export function push(
  map: Map<string, Map<string, GraphSymbol[]>>,
  outer: string,
  inner: string,
  symbol: GraphSymbol,
): void {
  let group = map.get(outer);
  if (!group) map.set(outer, (group = new Map<string, GraphSymbol[]>()));
  const list = group.get(inner);
  if (list) list.push(symbol);
  else group.set(inner, [symbol]);
}

export function push2<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export const compareText = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Layer 1: files whose package membership cannot be proven, treated exactly
 * like a file without a package clause. Go rejects a directory that mixes
 * package names, but mid-edit (renaming a package file by file) it is routine:
 * - a `_test` package declared by a file that is not a `_test.go` file;
 * - more than one non-`_test` package name among the files with no build
 *   constraint (no `//go:build`, no GOOS/GOARCH suffix), or among files with
 *   the same constraint (they are built together whenever it holds). Which
 *   name is the real one cannot be proven, so every such file is untrusted.
 * A constrained file is not compared with files of another constraint: a
 * `//go:build ignore` generator `package main` beside a library is valid.
 */
export function untrustedMembership(r: GoResolver): Set<string> {
  const out = new Set<string>();
  if (r.ignoreLossy) return out;
  const groups = new Map<string, { path: string; name: string }[]>();
  for (const file of r.context.files) {
    if (file.module !== r.moduleId || file.result.status === "failed") continue;
    const fact = (file.result.data as unknown as { go?: FileFact } | undefined)
      ?.go;
    if (fact?.package === undefined) continue;
    if (fact.package.endsWith("_test")) {
      if (!fact.test) out.add(file.path);
      continue;
    }
    const constraint = JSON.stringify([
      fact.build ?? null,
      fact.goos ?? null,
      fact.goarch ?? null,
    ]);
    const key = `${directoryOf(file.path)}\u0000${constraint}`;
    push2(groups, key, { path: file.path, name: fact.package });
  }
  for (const members of groups.values())
    if (new Set(members.map((member) => member.name)).size > 1)
      for (const member of members) out.add(member.path);
  return out;
}

/** Every folder that holds a file, of any language, and those that vendor. */
export function indexFolders(r: GoResolver): void {
  for (const file of r.context.files) {
    r.fileDirectories.add(directoryOf(file.path));
    const parts = file.path.split("/");
    for (let index = 0; index < parts.length - 1; index++)
      if (parts[index] === "vendor")
        r.vendorRoots.add(parts.slice(0, index).join("/"));
  }
}

export function index(
  r: GoResolver,
  /** The object that the index holds for a symbol. */
  held: (symbol: GraphSymbol) => GraphSymbol = (symbol) => symbol,
): void {
  // incremental.ts and `implementsKeyParts` fingerprint the facts used by
  // cross-file lookups here. New cross-file inputs must participate in both
  // proofs, or force a full pass.
  indexFolders(r);
  const untrusted = untrustedMembership(r);
  // Files that failed (a file that cannot be read is not valid code): nothing
  // in them is a target; their directory's packages may hold unseen
  // declarations (layer 1), and links that need them name them as the cause.
  const unknownMembers: { directory: string; test: boolean }[] = [];
  for (const file of r.context.files) {
    if (file.module !== r.moduleId) continue;
    if (file.result.status === "failed") {
      const directory = directoryOf(file.path);
      const test = file.path.endsWith("_test.go");
      push2(r.failedFiles, directory, { path: file.path, test });
      unknownMembers.push({ directory, test });
      continue;
    }
    const data = file.result.data as unknown as { go?: FileFact } | undefined;
    const parsed = data?.go;
    if (!parsed) continue;
    // An untrusted clause (valid code, unprovable membership) counts as no
    // clause: the file joins no package and its directory's packages may hold
    // unseen declarations.
    const { packageRange, predeclared, ...head } = parsed;
    void [packageRange, predeclared];
    let fact: FileInfo["fact"] = head;
    if (untrusted.has(file.path)) {
      const { package: _package, ...rest } = head;
      void _package;
      fact = rest;
      unknownMembers.push({
        directory: directoryOf(file.path),
        test: parsed.test,
      });
    }
    const directory = directoryOf(file.path);
    const info: FileInfo = {
      path: file.path,
      directory,
      fact,
      imports: new Map(),
      dots: [],
    };
    if (fact.package !== undefined) {
      const key = `${directory}\u0000${fact.package}`;
      let pkg = r.pkgs.get(key);
      if (!pkg) {
        pkg = { key, directory, name: fact.package, files: [] };
        const importPath = importPathOf(r.layout, directory);
        if (importPath !== undefined && !fact.package.endsWith("_test"))
          pkg.importPath = importPath;
        r.pkgs.set(key, pkg);
      }
      pkg.files.push(file.path);
      info.pkg = pkg;
    }
    r.files.set(file.path, info);
  }
  // A failed or untrusted file may belong to any package of its directory (an
  // external `_test` package only from a `_test.go` file).
  if (!r.ignoreLossy)
    for (const { directory, test } of unknownMembers)
      for (const pkg of r.pkgs.values())
        if (
          pkg.directory === directory &&
          (test || !pkg.name.endsWith("_test"))
        )
          r.lossyPackages.add(pkg.key);
  // A directory whose every file failed has no package here, but it is still
  // a package at that import path: a lossy placeholder, for reach only.
  if (!r.ignoreLossy)
    for (const directory of r.failedFiles.keys()) {
      if ([...r.pkgs.values()].some((pkg) => pkg.directory === directory))
        continue;
      const pkg: Pkg = {
        key: `${directory}\u0000(failed)`,
        directory,
        name: "(failed)",
        files: [],
      };
      const importPath = importPathOf(r.layout, directory);
      if (importPath !== undefined) pkg.importPath = importPath;
      r.failedOnly.set(pkg.key, pkg);
      r.lossyPackages.add(pkg.key);
    }
  const receiverMethods: {
    pkg: Pkg;
    receiver: string;
    symbol: GraphSymbol;
  }[] = [];
  for (const given of r.context.symbols) {
    if (given.module !== r.moduleId || !r.files.has(given.file)) continue;
    const symbol = held(given);
    r.symbolsById.set(symbol.id, symbol);
    if (
      TYPE_KINDS.has(symbol.kind) &&
      (symbol.data as { local?: boolean } | undefined)?.local
    )
      r.localTypes.set(`${symbol.file}\u0000${symbol.identity}`, symbol);
    r.byFileKey.set(`${symbol.file}\u0000${symbol.key}`, symbol);
    const pkg = r.files.get(symbol.file)!.pkg;
    if (!pkg) continue;
    const data = (symbol.data ?? {}) as { receiver?: string; owner?: string };
    if (symbol.kind === "package") pkg.symbol = symbol;
    else if (
      TYPE_KINDS.has(symbol.kind) ||
      symbol.kind === "var" ||
      symbol.kind === "const" ||
      (symbol.kind === "function" && symbol.name !== "init")
    )
      push(r.decls, pkg.key, symbol.name, symbol);
    else if (symbol.kind === "method" && data.receiver !== undefined) {
      // Keyed by the receiver's base type once every declaration is known.
      receiverMethods.push({ pkg, receiver: data.receiver, symbol });
      push2(r.methodsByName, symbol.name, symbol);
    } else if (data.owner !== undefined)
      // Fields and interface methods.
      addMember(r, pkg, data.owner, symbol);
  }
  for (const { pkg, receiver, symbol } of receiverMethods) {
    const base = receiverBase(
      (name) => (r.decls.get(pkg.key)?.get(name) ?? []).filter(isTypeSymbol),
      receiver,
    );
    if (base === undefined) r.uncertainMethodSets.add(pkg.key);
    addMember(r, pkg, base ?? receiver, symbol);
  }
  if (r.context.resolutionFiles) {
    // All embedding facts participate in method sets, including the ones
    // whose existing decisions are being reused. Only their parse facts
    // are needed, with the same source order as the complete input.
    for (const file of r.context.files)
      if (file.module === r.moduleId && r.files.has(file.path))
        indexEmbeds(r, file);
  } else {
    for (const { kind, sourceId, file, range, data } of r.context.links)
      if (kind === "embeds" && sourceId)
        push2(r.embedsBySource, sourceId, { file, range, data });
  }
  for (const info of r.files.values())
    for (const item of info.fact.imports) {
      const {
        pkgs: targets,
        uncertain,
        failed: cause,
      } = importTargets(r, info, item.path);
      const pkgs = uncertain ? [] : targets;
      const entry: ImportEntry = {
        path: item.path,
        pkgs,
        reach: targets,
        ...(uncertain ? { uncertain: true as const } : {}),
        ...(cause ? { failed: cause } : {}),
      };
      if (item.alias === ".") info.dots.push(entry);
      else if (item.alias === "_") continue;
      else if (item.alias !== undefined) info.imports.set(item.alias, entry);
      else {
        const names = unique([
          ...targets.map((pkg) => pkg.name),
          ...(pkgs.length ? [] : [conventionalName(item.path)]),
        ]);
        for (const name of names) info.imports.set(name, entry);
      }
    }
}

/** Lists what each type of a file embeds, in source order. */
export function indexEmbeds(
  r: Pick<GoResolver, "byFileKey" | "embedsBySource">,
  { path, result }: ResolutionContext["files"][number],
): void {
  const embeds = result.links.filter((link) => link.kind === "embeds");
  embeds.sort(
    (a, b) =>
      a.range.start - b.range.start ||
      a.range.end - b.range.end ||
      compareText(a.targetName, b.targetName),
  );
  for (const { sourceKey, range, data } of embeds) {
    const owner = r.byFileKey.get(`${path}\u0000${sourceKey}`);
    if (owner) push2(r.embedsBySource, owner.id, { file: path, range, data });
  }
}

/**
 * The defined type a method's receiver names: the receiver itself, or, for an
 * alias (`type A = T; func (A) M()` declares T's M), the end of its chain of
 * same-package aliases. Undefined when it cannot be followed exactly (an alias
 * of a pointer, of another package's type, a cycle, build variants).
 */
export function receiverBase(
  /** The package's type declarations of a name. */
  typesOf: (name: string) => readonly Pick<GraphSymbol, "kind" | "data">[],
  receiver: string,
): string | undefined {
  const seen = new Set<string>();
  let current = receiver;
  for (;;) {
    const types = typesOf(current);
    if (!types.some((symbol) => symbol.kind === "alias")) return current;
    if (types.length !== 1 || seen.has(current)) return undefined;
    seen.add(current);
    const target = (types[0]!.data as { target?: TypeTerm } | undefined)
      ?.target;
    if (
      target?.k !== "n" ||
      target.q !== undefined ||
      target.p ||
      target.a?.length
    )
      return undefined;
    current = target.n;
  }
}

export function addMember(
  r: GoResolver,
  pkg: Pkg,
  name: string,
  symbol: GraphSymbol,
): void {
  const owner = `${pkg.key}\u0000${name}`;
  push2(r.members, `${owner}\u0000${symbol.name}`, symbol);
  if (symbol.kind === "method") {
    let names = r.memberMethodNames.get(owner);
    if (!names) r.memberMethodNames.set(owner, (names = new Set()));
    names.add(symbol.name);
  }
}
