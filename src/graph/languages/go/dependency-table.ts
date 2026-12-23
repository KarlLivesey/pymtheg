// SPDX-License-Identifier: MIT
// A dependency package's API from its own source, in the standard-library
// table's shape (stdlib.ts), so members of dependency types resolve by the
// same rules as members of standard-library types. The source is the
// module's files in Go's module cache at the version go.sum pins
// (`verifiedPackageDirectory`); it is parsed with the Go extractor, once per
// resolver run, and each file's read is kept between processes
// (dependency-cache.ts). Only what every ordinary build declares is answered: a file
// with a build constraint (a `//go:build` line, a GOOS/GOARCH file name, or
// cgo) is not read, so what it declares is unknown and never answered.
// Members are those declared on the type itself (depth 0), which Go's
// selector rule always prefers to promoted ones; a promoted member is not
// known here, so it is not answered.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { contentHash } from "../../identity.js";
import type { Json, ParseResult } from "../../types.js";
import { fileFacts, fileConstraint } from "./constraints.js";
import { keptFileRead, type FailedRead } from "./dependency-cache.js";
import {
  goHeader,
  goModCache,
  goSums,
  type PackageDirectory,
  type PackageName,
  type SourceMissing,
  verifiedPackageDirectory,
} from "./dependency-names.js";
import { libraryOrigin, type LibraryOrigin } from "./gomod.js";
import { conventionalName } from "./import-names.js";
import type { Desc, FileFact, TypeTerm } from "./model.js";
import type {
  StdMember,
  StdNamed,
  StdObject,
  StdType,
  StdUncertain,
} from "./stdlib.js";

/** One dependency package's API, as far as its source proves it. */
export interface DependencyPackage {
  path: string;
  origin: LibraryOrigin;
  types: Map<string, StdNamed>;
  /** Alias name -> the named type it denotes. */
  aliases: Map<string, { pkg: string; name: string }>;
  objects: Map<string, StdObject>;
  /** A package that it imports is not in the module cache, so types are
   * unknown that a download makes known. */
  waits?: true;
}
/** The parser of dependency files, and where their reads are kept. */
export interface DependencySource {
  parse: (path: string, text: string) => ParseResult;
  readsFolder?: string | undefined;
  /**
   * The files found unreadable, and why: their packages have no table. A
   * file here is not tried again, so one analysis agrees with itself.
   */
  unreadable: Map<string, FailedRead>;
  /** What was looked for in the module cache and is not there, by path. */
  absent: Set<string>;
}
export type DependencyLookup = DependencyPackage | SourceMissing | undefined;

/** What the table needs from the resolver: plain data and its memo. */
export interface DependencyReader {
  layout: Parameters<typeof libraryOrigin>[0];
  vendored: (directory: string) => boolean;
  contextFiles: Parameters<typeof goSums>[0];
  /** Parses one Go file with the module's extractor (synchronous). */
  parse?: (path: string, text: string) => ParseResult;
  /** Where file reads are kept between processes (dependency-cache.ts). */
  readsFolder?: string;
  unreadable: DependencySource["unreadable"];
  absent: DependencySource["absent"];
  /** By main-module directory and import path. */
  packages: Map<string, DependencyLookup>;
  sums?: { cache: string | undefined; sums: Map<string, string> };
  /** A dependency package's name from its source, for qualifiers in it. */
  packageName: (origin: LibraryOrigin, path: string) => PackageName | undefined;
  /** What kept tables are valid for (`keptTables`). */
  keptKey?: string;
}

const UNKNOWN: StdType = { k: "unknown" };
const MAX_FILE = 4 * 1024 * 1024;
const SINCE = "1.0";

/**
 * The dependency package at `path` as the main module whose directory is
 * `moduleDirectory` builds it: its origin must name the module and a proven
 * version, which go.sum pins.
 */
export function dependencyPackage(
  reader: DependencyReader,
  moduleDirectory: string,
  path: string,
): DependencyLookup {
  const key = `${moduleDirectory}\u0000${path}`;
  if (reader.packages.has(key)) return reader.packages.get(key);
  reader.packages.set(key, undefined);
  const tables = keptTables(reader);
  let found: DependencyLookup = tables.get(key);
  if (!found) {
    found = readPackage(reader, moduleDirectory, path);
    if (found && !("missing" in found) && !found.waits) tables.set(key, found);
  }
  reader.packages.set(key, found);
  return found;
}

/**
 * Tables read from verified source, kept between resolver runs (the notes
 * and resolution builds, and later indexes) while the project's module files
 * and the module cache location are the same: a verified module version's
 * source never changes, and the tables depend on nothing else but the names
 * of what it imports. Only tables that know those are kept; a missing package
 * is looked up again, so a download is seen.
 */
let kept: { key: string; tables: Map<string, DependencyPackage> } | undefined;

function keptTables(reader: DependencyReader): Map<string, DependencyPackage> {
  reader.keptKey ??= contentHash(
    JSON.stringify([
      goModCache(process.env) ?? "",
      reader.contextFiles.map((file) => [file.path, file.status, file.text]),
    ]),
  );
  if (kept?.key !== reader.keptKey)
    kept = { key: reader.keptKey, tables: new Map() };
  return kept.tables;
}

/** Notes the path that `found` says is not in the module cache. */
export function noteAbsent(
  { absent }: Pick<DependencyReader, "absent">,
  found: PackageDirectory | PackageName | undefined,
): void {
  if (found && "lookedFor" in found) absent.add(found.lookedFor);
}

function readPackage(
  reader: DependencyReader,
  moduleDirectory: string,
  path: string,
): DependencyLookup {
  if (!reader.parse) return undefined;
  const origin = libraryOrigin(
    reader.layout,
    moduleDirectory,
    path,
    reader.vendored,
  );
  if (origin?.ecosystem !== "go" || !origin.module || !origin.version)
    return undefined;
  reader.sums ??= {
    cache: goModCache(process.env),
    sums: goSums(reader.contextFiles),
  };
  const { cache, sums } = reader.sums;
  if (!cache) return undefined;
  const found = verifiedPackageDirectory(
    cache,
    sums,
    origin.module,
    origin.version,
    path,
  );
  noteAbsent(reader, found);
  if (!found || "missing" in found) return found;
  const own = reader.packageName(origin, path);
  if (!own || "missing" in own) return { missing: "unreadable" };
  const { name } = own;
  const files: { symbols: Draft[]; fact: FileFact }[] = [];
  for (const entry of found.entries.sort()) {
    if (
      !entry.endsWith(".go") ||
      entry.endsWith("_test.go") ||
      entry.startsWith(".") ||
      entry.startsWith("_")
    )
      continue;
    const file = join(found.directory, entry);
    let text: string;
    try {
      const stat = statSync(file);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_FILE) return { missing: "unreadable" };
      text = readFileSync(file, "utf8");
    } catch {
      return { missing: "unreadable" };
    }
    // Only files every ordinary build compiles: no `//go:build` line, no
    // GOOS/GOARCH file name, no cgo. Another package's file (a `//go:build
    // ignore` generator) is not part of it.
    const header = goHeader(text);
    if (header?.name !== name || header.build !== undefined) continue;
    const named = fileFacts(entry);
    if (named.goos !== undefined || named.goarch !== undefined) continue;
    const place = `${origin.module}@${origin.version}${path.slice(origin.module.length)}/${entry}`;
    if (reader.unreadable.has(place)) return { missing: "unreadable" };
    const parse = reader.parse;
    const read = keptFileRead(reader.readsFolder, entry, text, () => {
      const result = parse(entry, text);
      if (result.status !== "clean")
        return {
          failed: result.diagnostics[0]?.message ?? "no reason given",
          ...(result.failureKind === "transient" ? { transient: true } : {}),
        };
      const { go: fact } = result.data as unknown as { go: FileFact };
      // Only the package-level declarations the table reads: the file's
      // links and bodies are dropped at once, so memory holds one file's
      // parse.
      return {
        symbols: result.symbols.filter(
          (symbol) => KEPT_KINDS.has(symbol.kind) && !dataOf(symbol).local,
        ),
        fact,
      };
    });
    if ("failed" in read) {
      reader.unreadable.set(place, read);
      return { missing: "unreadable" };
    }
    if (fileConstraint(read.fact)?.k !== "t") continue;
    files.push(read);
  }
  return tableOf(reader, moduleDirectory, path, origin, files);
}

type Draft = ParseResult["symbols"][number];
const KEPT_KINDS = new Set([
  "struct",
  "interface",
  "type",
  "alias",
  "field",
  "method",
  "function",
  "var",
]);
const dataOf = (symbol: Draft) =>
  (symbol.data ?? {}) as Record<string, Json | undefined>;

function tableOf(
  reader: DependencyReader,
  moduleDirectory: string,
  path: string,
  origin: LibraryOrigin,
  files: { symbols: Draft[]; fact: FileFact }[],
): DependencyPackage {
  const pkg: DependencyPackage = {
    path,
    origin,
    types: new Map(),
    aliases: new Map(),
    objects: new Map(),
  };
  // Package-level types first: a member's owner and an unqualified type name.
  const declared = new Set<string>();
  const generic = new Set<string>();
  for (const { symbols } of files)
    for (const symbol of symbols) {
      if (!["struct", "interface", "type", "alias"].includes(symbol.kind))
        continue;
      if (dataOf(symbol).local) continue;
      declared.add(symbol.name);
      if (dataOf(symbol).generic) generic.add(symbol.name);
    }
  for (const { symbols, fact } of files) {
    const imports = qualifiers(reader, moduleDirectory, fact, pkg);
    const type = (term: Json | undefined, opaque: boolean): StdType =>
      opaque ? UNKNOWN : termType(term as TypeTerm | undefined);
    const termType = (term: TypeTerm | undefined): StdType => {
      if (!term) return UNKNOWN;
      switch (term.k) {
        case "n": {
          if (term.p) return term.n === "error" ? BUILTIN_ERROR : UNKNOWN;
          const target = term.q === undefined ? path : imports.get(term.q);
          if (target === undefined) return UNKNOWN;
          if (target === path && !declared.has(term.n)) return UNKNOWN;
          return {
            k: "named",
            pkg: target,
            name: term.n,
            ...(term.a?.length || (target === path && generic.has(term.n))
              ? { parametric: true as const }
              : {}),
          };
        }
        case "ptr":
          return { k: "ptr", e: termType(term.e) };
        case "sl":
        case "ar":
          return { k: "slice", e: termType(term.e) };
        case "map":
          return { k: "map", key: termType(term.key), e: termType(term.e) };
        case "ch":
          return { k: "chan", e: termType(term.e) };
        case "fn":
          return { k: "func", results: term.r.map(termType) };
        default:
          return UNKNOWN;
      }
    };
    const descType = (desc: Desc | undefined, opaque: boolean): StdType => {
      if (!desc || opaque) return UNKNOWN;
      switch (desc.k) {
        case "val":
          return termType({
            k: "n",
            n: desc.t.n,
            ...(desc.t.q === "" ? { p: true as const } : {}),
            ...(desc.t.q ? { q: desc.t.q } : {}),
          });
        case "cont": {
          const e = descType(desc.e, false);
          return desc.key
            ? { k: "map", key: descType(desc.key, false), e }
            : desc.ch
              ? { k: "chan", e }
              : { k: "slice", e };
        }
        case "func":
          return {
            k: "func",
            results: desc.r.map((item) => descType(item, false)),
          };
        default:
          return UNKNOWN;
      }
    };
    // A field's type: its description, or (an embedded field) the type
    // written, under its `*`.
    const fieldType = (
      data: Record<string, Json | undefined>,
      opaque: boolean,
    ): StdType => {
      if (data.v) return descType(data.v as Desc, opaque);
      const written = data.t as { q?: string; n: string } | undefined;
      if (!written || opaque) return UNKNOWN;
      const named = termType({
        k: "n",
        n: written.n,
        ...(written.q === "" ? { p: true as const } : {}),
        ...(written.q ? { q: written.q } : {}),
      });
      return data.pointer ? { k: "ptr", e: named } : named;
    };
    for (const symbol of symbols) {
      const data = dataOf(symbol);
      if (data.local) continue;
      const results = (owner: string | undefined) => {
        const sig = data.sig as { r?: TypeTerm[] } | undefined;
        const opaque = !!data.generic || (!!owner && generic.has(owner));
        return (sig?.r ?? []).map((term) => type(term as Json, opaque));
      };
      switch (symbol.kind) {
        case "struct":
        case "interface":
        case "type":
          namedOf(pkg, symbol.name, symbol.kind);
          break;
        case "alias": {
          const target = termType(data.target as TypeTerm | undefined);
          if (target.k === "named")
            pkg.aliases.set(symbol.name, {
              pkg: target.pkg,
              name: target.name,
            });
          break;
        }
        case "field":
        case "method": {
          const owner = (data.receiver ?? data.owner) as string | undefined;
          if (!owner) continue;
          const named = namedOf(pkg, owner);
          if (named.members.has(symbol.name)) {
            // Declared twice (another build's file): not one answer.
            named.members.set(symbol.name, uncertain(symbol.name));
            continue;
          }
          const member: StdMember = {
            kind: symbol.kind,
            name: symbol.name,
            ownerPkg: path,
            ownerType: owner,
            depth: 0,
            since: SINCE,
            ...(symbol.kind === "method"
              ? { results: results(owner) }
              : { type: fieldType(data, generic.has(owner)) }),
          };
          named.members.set(symbol.name, member);
          break;
        }
        case "function":
          pkg.objects.set(symbol.name, {
            k: "func",
            since: SINCE,
            results: results(undefined),
          });
          break;
        case "var":
          pkg.objects.set(symbol.name, {
            k: "value",
            since: SINCE,
            type: descType(data.d as Desc | undefined, false),
          });
          break;
      }
    }
  }
  for (const [name, named] of pkg.types)
    pkg.objects.set(name, { k: "type", type: named });
  return pkg;
}

const BUILTIN_ERROR: StdType = { k: "named", pkg: "builtin", name: "error" };

const uncertain = (name: string): StdUncertain => ({
  kind: "uncertain",
  name,
  depth: 0,
});

function namedOf(
  pkg: DependencyPackage,
  name: string,
  kind?: string,
): StdNamed {
  let named = pkg.types.get(name);
  if (!named) {
    named = {
      pkg: pkg.path,
      name,
      shape: "n",
      since: SINCE,
      members: new Map(),
    };
    pkg.types.set(name, named);
  }
  if (kind === "struct") named.shape = "s";
  else if (kind === "interface") named.shape = "i";
  return named;
}

/**
 * The import path each qualifier of a dependency file binds: an explicit
 * name; a standard-library package's conventional name; a dependency
 * package's name read from its own source. A qualifier no import is proven
 * to bind is absent (its types are unknown).
 */
function qualifiers(
  reader: DependencyReader,
  moduleDirectory: string,
  fact: FileFact,
  pkg: DependencyPackage,
): Map<string, string> {
  const out = new Map<string, string>();
  const unproven = new Set<string>();
  for (const item of fact.imports) {
    if (item.alias === "_" || item.alias === ".") continue;
    let name = item.alias;
    if (name === undefined) {
      const origin = libraryOrigin(
        reader.layout,
        moduleDirectory,
        item.path,
        reader.vendored,
      );
      if (origin?.ecosystem === "go-std") name = conventionalName(item.path);
      else if (origin) {
        const found = reader.packageName(origin, item.path);
        if (found && "lookedFor" in found) pkg.waits = true;
        else if (found && "name" in found) name = found.name;
      }
    }
    if (name === undefined) continue;
    if (out.has(name)) unproven.add(name);
    out.set(name, item.path);
  }
  for (const name of unproven) out.delete(name);
  return out;
}
