// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import { directoryOfImport, importPathOf } from "./gomod.js";
import { satisfiableAnyTags } from "./constraints.js";
import {
  BUILTIN_FUNCTIONS,
  PREDECLARED_TYPES,
  PREDECLARED_VALUES,
} from "./model.js";
import {
  type Entity,
  exported,
  type FileInfo,
  NONE,
  type Pkg,
  unique,
  UNSEEN,
} from "./resolver-types.js";
import { constraintOf } from "./resolve-build.js";
import type { GoResolver } from "./resolve.js";

/** The packages an import path may be, from one importing file (see `importTargets`). */
export interface ImportTargets {
  pkgs: Pkg[];
  uncertain: boolean;
  failed?: string[];
  /** Two modules certainly provide the package: Go rejects the import. */
  ambiguous?: true;
}

/**
 * Go import rules over the snapshot, in the importing file's own module
 * context: the packages the path may be, and whether which one Go uses is
 * uncertain (several possible destinations, not all of them captured: one is
 * outside the project, or a directory has no captured package). Counting the
 * captured candidates is never proof.
 */
export function importTargets(
  r: GoResolver,
  from: FileInfo,
  path: string,
): ImportTargets {
  // The answer depends on the importing directory (its module) and, for the
  // failed-file cause, on whether the importer is a test file.
  const key = `${from.directory}\u0000${from.fact.test}\u0000${path}`;
  let found = r.importMemo.get(key);
  if (!found)
    r.importMemo.set(key, (found = computeImportTargets(r, from, path)));
  return found;
}

export function computeImportTargets(
  r: GoResolver,
  from: FileInfo,
  path: string,
): ImportTargets {
  // A package under `testdata`, `_x` or `.x` is imported like any other (the
  // go tool skips those directories only when expanding `./...` patterns),
  // and a module may itself sit under one (cli/cli's `.github/…/tool`).
  const { providers } = directoryOfImport(r.layout, from.directory, path);
  if (!providers.length) return { pkgs: [], uncertain: false };
  const parts = path.split("/");
  const internal = parts.lastIndexOf("internal");
  if (internal >= 0) {
    const parent = parts.slice(0, internal).join("/");
    const importer = importPathOf(r.layout, from.directory);
    if (
      importer === undefined ||
      !(
        parent === "" ||
        importer === parent ||
        importer.startsWith(`${parent}/`)
      )
    )
      return { pkgs: [], uncertain: false };
  }
  // A package is there only with a file Go can build ("build constraints
  // exclude all Go files" otherwise); `ignore` is the conventional tag
  // that is never set.
  const byDirectory = packagesByDirectory(r);
  const found = providers.map((provider) => ({
    provider,
    // In the packages' own order, as the whole list would give them.
    pkgs: [...new Set(provider.directories)]
      .flatMap((directory) => byDirectory.get(directory) ?? [])
      .filter(
        (pkg) =>
          !pkg.name.endsWith("_test") &&
          pkg.name !== "main" &&
          pkg.files.some((file) => buildable(r, file)),
      )
      .sort((a, b) => byDirectory.order.get(a)! - byDirectory.order.get(b)!),
  }));
  // Two modules that certainly have the package: an ambiguous import.
  const certain = found.filter(
    (item) =>
      !item.provider.uncertain &&
      item.provider.directories.length === 1 &&
      item.pkgs.length,
  );
  if (certain.length > 1)
    return { pkgs: [], uncertain: false, ambiguous: true };
  const pkgs = unique(found.flatMap((item) => item.pkgs));
  const possible = found.filter(
    (item) => item.pkgs.length || item.provider.uncertain,
  );
  let uncertain: boolean;
  if (possible.length > 1) uncertain = true;
  else {
    // One module: certain unless the package may come from outside, or
    // from one of several replacements of which some are not captured.
    const { provider, pkgs: own } = possible[0] ?? found[0]!;
    const captured = new Set(own.map((pkg) => pkg.directory));
    const count = provider.directories.length + (provider.uncertain ? 1 : 0);
    uncertain =
      count > 1 &&
      (provider.uncertain || captured.size < provider.directories.length);
  }
  // Every file of the package failed (nothing valid there): the import needs
  // code in those files, so it is failed with them as the cause.
  if (!pkgs.length && !providers.some((provider) => provider.uncertain)) {
    const cause = providers
      .flatMap((provider) => provider.directories)
      .flatMap((directory) =>
        failedCause(
          r,
          directory,
          from.fact.test && from.directory === directory,
        ),
      );
    if (cause.length) return { pkgs, uncertain: false, failed: cause };
  }
  return { pkgs, uncertain };
}

/**
 * The resolver's packages by directory, with each package's place in
 * `r.pkgs`; made again when packages were added since.
 */
type ByDirectory = Map<string, Pkg[]> & { order: Map<Pkg, number> };
const byDirectoryOf = new WeakMap<GoResolver, ByDirectory>();
function packagesByDirectory(r: GoResolver): ByDirectory {
  const known = byDirectoryOf.get(r);
  if (known && known.order.size === r.pkgs.size) return known;
  const index = Object.assign(new Map<string, Pkg[]>(), {
    order: new Map<Pkg, number>(),
  });
  for (const pkg of r.pkgs.values()) {
    index.order.set(pkg, index.order.size);
    const list = index.get(pkg.directory);
    if (list) list.push(pkg);
    else index.set(pkg.directory, [pkg]);
  }
  byDirectoryOf.set(r, index);
  return index;
}

/** Can Go build this file in some configuration (`ignore` never set)? */
export function buildable(r: GoResolver, path: string): boolean {
  let answer = r.buildableMemo.get(path);
  if (answer === undefined) {
    const constraint = constraintOf(r, path);
    answer =
      !constraint ||
      satisfiableAnyTags([
        constraint,
        { k: "not", x: { k: "v", n: "ignore" } },
      ]) !== false;
    r.buildableMemo.set(path, answer);
  }
  return answer;
}

export function pkgOf(r: GoResolver, symbol: GraphSymbol): Pkg | undefined {
  return r.files.get(symbol.file)?.pkg;
}

/** Declarations in _test.go files are visible only to test files of the same directory. */
export function visible(
  r: GoResolver,
  symbol: GraphSymbol,
  from: string | undefined,
): boolean {
  if (from === undefined) return true;
  const declared = r.files.get(symbol.file);
  if (!declared?.fact.test) return true;
  const reader = r.files.get(from);
  return !!reader?.fact.test && reader.directory === declared.directory;
}

/** Unexported identifiers are distinct per package: only accessible from their own. */
export function accessible(
  r: GoResolver,
  symbol: GraphSymbol,
  access: string | undefined,
): boolean {
  return exported(symbol.name) || pkgOf(r, symbol)?.key === access;
}

// ---- names and types ---------------------------------------------------

export function packageDecl(
  r: GoResolver,
  pkg: Pkg,
  name: string,
  from: string,
): GraphSymbol[] {
  return (r.decls.get(pkg.key)?.get(name) ?? []).filter((symbol) =>
    visible(r, symbol, from),
  );
}

/**
 * A package has two builds. In the test build a package-level declaration in
 * an in-package `_test.go` file shadows the universe (and anything outside the
 * package block) for every file of the package. So a non-test file's reading
 * of such a name differs between the builds: unknown. The external `_test`
 * package is a different package and shares no scope.
 */
export function testShadowed(
  r: GoResolver,
  info: FileInfo,
  name: string,
): boolean {
  if (!info.pkg || info.fact.test) return false;
  return (r.decls.get(info.pkg.key)?.get(name) ?? []).some(
    (symbol) => r.files.get(symbol.file)?.fact.test,
  );
}

/**
 * Failed files of a directory that a reader can see: a non-test reader only
 * the non-test ones; a test file all of them. Sorted.
 */
export function failedCause(
  r: GoResolver,
  directory: string,
  test: boolean,
): string[] {
  if (r.ignoreLossy) return [];
  return (r.failedFiles.get(directory) ?? [])
    .filter((file) => test || !file.test)
    .map((file) => file.path)
    .sort();
}

/** Layer 1: the package may hold declarations no parse tree shows. */
export function lossy(r: GoResolver, pkg: Pkg | undefined): boolean {
  return !!pkg && r.lossyPackages.has(pkg.key);
}

/**
 * The one package-level lookup (unqualified, qualified, dot-imported and
 * universe names all go through it): `name` in the package block of `pkgs`, as
 * the file `reader` sees it. The valid declarations; or, when there are none,
 * the failed files that could have declared it (a link that needs them fails
 * with them as its cause). Those are each directory's failed non-test files,
 * and its failed `_test.go` files when the test build of the reader's own
 * directory includes them: the reader is a test file there, or the name is a
 * universe name (a test-file declaration shadows it for every file of the
 * package).
 */
export function scopeLookup(
  r: GoResolver,

  pkgs: Pkg[],
  name: string,
  reader: FileInfo,
  exportedOnly: boolean,
): { syms: GraphSymbol[]; cause: string[] } {
  if (exportedOnly && !exported(name)) return { syms: [], cause: [] };
  const syms = pkgs.flatMap((pkg) => packageDecl(r, pkg, name, reader.path));
  if (syms.length) return { syms, cause: [] };
  const universe =
    PREDECLARED_TYPES.has(name) ||
    PREDECLARED_VALUES.has(name) ||
    BUILTIN_FUNCTIONS.has(name);
  const cause = unique(
    pkgs.flatMap((pkg) =>
      failedCause(
        r,
        pkg.directory,
        pkg.directory === reader.directory && (reader.fact.test || universe),
      ),
    ),
  ).sort();
  return { syms: [], cause };
}

export function lookupName(r: GoResolver, name: string, from: string): Entity {
  const info = r.files.get(from);
  if (!info) return NONE;
  // An intact package-level declaration: a second one would not compile.
  const own = info.pkg
    ? scopeLookup(r, [info.pkg], name, info, false)
    : { syms: [], cause: [] };
  if (own.syms.length) return { e: "syms", syms: own.syms };
  // A file-block import cannot share a name with a package-level declaration.
  const imported = info.imports.get(name);
  if (imported?.failed) return { e: "unknown", cause: imported.failed };
  if (imported) return { e: "pkg", pkgs: imported.pkgs, path: imported.path };
  // A failed file of the package could have declared it (a universe name too).
  if (own.cause.length) return { e: "unknown", cause: own.cause };
  // Anything else (dot-import, builtin, predeclared, or nothing) an unseen
  // declaration of a lossy package could shadow; or, read by a non-test file, a
  // declaration in a same-package `_test.go` file shadows in the test build.
  if (lossy(r, info.pkg) || testShadowed(r, info, name)) return UNSEEN;
  const dotted: GraphSymbol[] = [];
  const cause: string[] = [];
  let externalDot = false;
  for (const dot of info.dots) {
    if (dot.failed) cause.push(...dot.failed);
    if (!dot.pkgs.length) externalDot = true;
    const found = scopeLookup(r, dot.pkgs, name, info, true);
    dotted.push(...found.syms);
    cause.push(...found.cause);
  }
  if (dotted.length) return { e: "syms", syms: dotted };
  if (cause.length) return { e: "unknown", cause: unique(cause).sort() };
  // A dot-imported external package may declare it.
  return externalDot && exported(name) ? { e: "external", name } : NONE;
}
