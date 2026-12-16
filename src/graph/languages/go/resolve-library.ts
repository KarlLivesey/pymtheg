// SPDX-License-Identifier: MIT
import type { GraphLink, LibraryTarget } from "../../types.js";
import { type LibraryOrigin, libraryOrigin, moduleOf } from "./gomod.js";
import { dependencyPackage } from "./dependency-table.js";
import {
  BUILTIN_FUNCTIONS,
  PREDECLARED_TYPES,
  type Desc,
  type TypeRef,
} from "./model.js";
import { conventionalName, plausibleNames } from "./import-names.js";
import {
  cachedPackageName,
  goModCache,
  goSums,
  type PackageName,
} from "./dependency-names.js";
import {
  exported,
  externalValue,
  type FileInfo,
  isTypeSymbol,
  staticDesc,
  type TypeValue,
} from "./resolver-types.js";
import type { ToolchainFact } from "./toolchain-facts.js";
import { stdQualified } from "./resolve-std.js";
import { denote } from "./resolve-denote.js";
import { importTargets, lookupName } from "./resolve-scope.js";
import { sameType, valueType } from "./resolve-typeof.js";
import type { GoResolver } from "./resolve.js";

/** The library an import path names from this file's directory (see libraryOrigin). */
export function originOf(
  r: GoResolver,
  info: FileInfo,
  path: string,
): LibraryOrigin | undefined {
  const key = `${info.directory}\u0000${path}`;
  let found = r.originMemo.get(key);
  if (found === undefined) {
    found = testdataProvides(r, info.directory, path)
      ? null
      : (libraryOrigin(r.layout, info.directory, path, (directory) =>
          r.vendorRoots.has(directory),
        ) ?? null);
    r.originMemo.set(key, found);
  }
  return found ?? undefined;
}

/**
 * A file under a `testdata` directory whose tree supplies the imported
 * package itself (`testdata/src/<path>`, the GOPATH layout test harnesses
 * load, such as golang/tools' fake `fmt`): checkout code, never a library.
 */
export function testdataProvides(
  r: GoResolver,
  directory: string,
  path: string,
): boolean {
  const parts = directory.split("/");
  for (let index = parts.length - 1; index >= 0; index--)
    if (
      parts[index] === "testdata" &&
      r.fileDirectories.has(
        [...parts.slice(0, index + 1), "src", path].join("/"),
      )
    )
      return true;
  return false;
}

type UncertainImport =
  | "dependency-not-downloaded"
  | "qualifier-package-unproven";
export type LibraryBinding =
  | { path: string; origin: LibraryOrigin }
  | UncertainImport;

/** A qualifier has one meaning throughout the file after local names are bound. */
export function libraryImport(
  r: GoResolver,
  qualifier: string,
  info: FileInfo,
): LibraryBinding | undefined {
  // Type lookups can visit other files, including during global indexing.
  if (info.path !== r.decisionFile)
    return findLibraryImport(r, qualifier, info);
  if (!r.libraryBindings.has(qualifier))
    r.libraryBindings.set(qualifier, findLibraryImport(r, qualifier, info));
  return r.libraryBindings.get(qualifier);
}

/**
 * The library packages a qualifier written in `info` may bind: the
 * qualifier is no package-level or local declaration (locals are bound at
 * parse), every import of the file that can declare it names a package
 * outside the checkout, and none of them is checkout code. An explicit
 * import name binds itself; a standard-library package's name is its last
 * path element (before a `/vN` suffix); an unnamed dependency import binds
 * the package clause of a package the checkout does not hold. Only that
 * package's source states its clause; the path does not. The clause is read
 * from the module cache at the version go.sum verifies (`dependencyName`).
 * Without it, such an import binds the qualifier only when it is the file's
 * one import whose name is unproven (each import binds one distinct name, and
 * Go rejects an unused import) and the qualifier is a plausible name of its
 * path (`plausibleNames`). One binder: the target; several possible:
 * unresolved, since only one binds it.
 */
function findLibraryImport(
  r: GoResolver,
  qualifier: string,
  info: FileInfo,
): LibraryBinding | undefined {
  const entity = lookupName(r, qualifier, info.path);
  if (!(entity.e === "none" || (entity.e === "pkg" && !entity.pkgs.length)))
    return undefined;
  const bound: { path: string; origin: LibraryOrigin }[] = [];
  const unproven: { path: string; origin: LibraryOrigin | undefined }[] = [];
  let plausible = false;
  for (const item of info.fact.imports) {
    if (item.alias === "." || item.alias === "_") continue;
    let names: string[];
    let origin: LibraryOrigin | undefined;
    if (item.alias !== undefined) names = [item.alias];
    else {
      const { pkgs } = importTargets(r, info, item.path);
      origin = pkgs.length ? undefined : originOf(r, info, item.path);
      if (pkgs.length) names = pkgs.map((pkg) => pkg.name);
      else if (origin?.ecosystem === "go-std")
        names = [conventionalName(item.path)];
      else {
        const read = origin && dependencyName(r, origin, item.path);
        if (read && "name" in read) names = [read.name];
        else {
          names = plausibleNames(item.path);
          if (item.path !== "C")
            unproven.push({
              path: item.path,
              origin:
                origin && read?.missing === "not-downloaded"
                  ? { ...origin, notDownloaded: true }
                  : origin,
            });
          if (names.includes(qualifier)) plausible = true;
          continue;
        }
      }
    }
    if (!names.includes(qualifier)) continue;
    origin ??= originOf(r, info, item.path);
    const entry = info.imports.get(qualifier);
    // A binder that is or may be checkout code: not a library at all.
    if (
      !origin ||
      importTargets(r, info, item.path).pkgs.length ||
      (entry && entry.path === item.path && (entry.uncertain || entry.failed))
    )
      return undefined;
    if (!bound.some((other) => other.path === item.path))
      bound.push({ path: item.path, origin });
  }
  if (plausible)
    for (const item of unproven) {
      const entry = info.imports.get(qualifier);
      if (
        !item.origin ||
        (entry && entry.path === item.path && (entry.uncertain || entry.failed))
      )
        return undefined;
      if (!bound.some((other) => other.path === item.path))
        bound.push({ path: item.path, origin: item.origin });
    }
  // Only one package can bind the name. Keep the reason, not a list of
  // unverified targets for every qualifier in the file.
  if (bound.length > 1)
    return bound.some(({ origin }) => origin.notDownloaded)
      ? "dependency-not-downloaded"
      : "qualifier-package-unproven";
  return bound[0];
}

/**
 * A dependency package's name from its module's source in the module cache,
 * when the module and its version are proven and go.sum pins that version.
 */
export function dependencyName(
  r: GoResolver,
  origin: LibraryOrigin,
  importPath: string,
): PackageName | undefined {
  if (!origin.module || !origin.version) return undefined;
  const key = `${origin.module}@${origin.version}\u0000${importPath}`;
  if (r.dependencyNames.has(key)) return r.dependencyNames.get(key);
  r.dependencySums ??= {
    cache: goModCache(process.env),
    sums: goSums(r.context.contextFiles),
  };
  const { cache, sums } = r.dependencySums;
  const found = cache
    ? cachedPackageName(cache, sums, origin.module, origin.version, importPath)
    : undefined;
  r.dependencyNames.set(key, found);
  return found;
}

export function libraryTarget(
  r: GoResolver,

  origin: LibraryOrigin,
  unit: string,
  symbol: string | undefined,
  evidence: LibraryTarget["evidence"],
): LibraryTarget {
  return {
    ecosystem: origin.ecosystem,
    unit,
    ...(symbol === undefined ? {} : { symbol }),
    ...(origin.version !== undefined && origin.versionSource !== undefined
      ? { version: origin.version, versionSource: origin.versionSource }
      : {}),
    evidence,
  };
}

/**
 * What the source proves about a link into a library: an import's unit
 * (`import-path`); a builtin call no declaration shadows
 * (`declared-builtin`, unit `builtin`); or an exported name selected from
 * a library package's qualifier, as a call, value or type
 * (`import-binding`). A member selected on a value of a library type is
 * not: its declaring owner may be promoted from an embedded type, which
 * only the library's source shows.
 */
export function libraryOf(
  r: GoResolver,

  link: GraphLink,
): LibraryTarget | UncertainImport | undefined {
  const info = r.files.get(link.file);
  if (!info) return undefined;
  const data = (link.data ?? {}) as {
    expr?: Desc;
    t?: TypeRef;
    path?: string;
    builtinName?: boolean;
  };
  if (link.kind === "imports") {
    if (!data.path) return undefined;
    const origin = originOf(r, info, data.path);
    return origin
      ? libraryTarget(r, origin, data.path, undefined, "import-path")
      : undefined;
  }
  if (
    link.kind === "calls" &&
    data.builtinName &&
    data.expr?.k === "name" &&
    data.expr.n === link.targetName &&
    BUILTIN_FUNCTIONS.has(link.targetName) &&
    r.builtins.has(link.id)
  )
    return libraryTarget(
      r,
      { ecosystem: "go-std" },
      "builtin",
      link.targetName,
      "declared-builtin",
    );
  if (!["calls", "references", "embeds"].includes(link.kind)) return undefined;
  let qualifier: string;
  let name: string;
  if (data.t) {
    if (!data.t.q || data.t.l !== undefined) return undefined;
    qualifier = data.t.q;
    name = data.t.n;
  } else if (data.expr) {
    // `(*p.T)(x)`: the conversion names `p.T` as `p.T(x)` does.
    const written =
      link.kind === "calls" &&
      data.expr.k === "unknown" &&
      data.expr.p !== undefined &&
      data.expr.m?.length === 1
        ? data.expr.m[0]!
        : data.expr;
    const expr = written.k === "inst" ? written.x : written;
    if (expr.k !== "sel" || expr.x.k !== "name") return undefined;
    if (written.k === "inst") {
      // An import alone cannot tell a generic callee from a table of funcs.
      const object = stdQualified(r, expr, link.file);
      if (object?.t === "value") return undefined;
      if (!object) {
        if (!written.arg) return undefined;
        const arg = denote(r, written.arg, link.file, 0);
        if (
          !(
            arg.e === "none" &&
            written.arg.k === "name" &&
            PREDECLARED_TYPES.has(written.arg.n)
          ) &&
          !(arg.e === "external" && arg.std?.t === "type") &&
          !(arg.e === "syms" && arg.syms.length && arg.syms.every(isTypeSymbol))
        )
          return undefined;
      }
    }
    qualifier = expr.x.n;
    name = expr.n;
  } else return undefined;
  // Another package's unexported name is not accessible.
  if (!exported(name)) return undefined;
  const bound = libraryImport(r, qualifier, info);
  if (!bound || typeof bound === "string") return bound;
  return libraryTarget(r, bound.origin, bound.path, name, "import-binding");
}

/**
 * A member selected on a value whose type is outside the checkout and
 * comes from a library package (`buf.Write` on a `bytes.Buffer`, a field
 * of `os.Stdout`, a method on a library call's result): unresolved, with
 * its reason. `not-downloaded`: the dependency module whose source would
 * decide it is not in the module cache.
 */
export function libraryMember(
  r: GoResolver,
  link: GraphLink,
): false | "member" | "not-downloaded" {
  let desc = (link.data as { expr?: Desc } | undefined)?.expr;
  if (desc?.k === "inst") desc = desc.x;
  if (desc?.k !== "sel") return false;
  const info = r.files.get(link.file);
  if (!info) return false;
  const base = denote(r, staticDesc(desc.x), link.file, 0);
  let type: TypeValue | undefined;
  if (base.e === "value") type = base.type;
  else if (base.e === "external") type = externalValue(base);
  else if (base.e === "syms" && !base.syms.every(isTypeSymbol))
    type = sameType(
      r,
      base.syms.map((symbol) => valueType(r, symbol, 1)),
    );
  if (type?.kind !== "external") return false;
  const name = type.name.replace(/(\(\))+$/, "");
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  const path = name.slice(0, dot);
  const origin = originOf(r, info, path);
  if (!origin) return false;
  const main = moduleOf(r.layout, info.directory)?.directory;
  // A type named `path.Name` (not a call result's description).
  const source =
    origin.ecosystem === "go" &&
    main !== undefined &&
    /^[^()]+$/.test(path) &&
    /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name.slice(dot + 1))
      ? dependencyPackage(r.dependencies, main, path)
      : undefined;
  return source && "missing" in source && source.missing === "not-downloaded"
    ? "not-downloaded"
    : "member";
}

/**
 * The toolchain route's library target (W3-L facts, C-14): a builtin, or
 * the standard-library or dependency object go/types selected. A member
 * gets `declaring-owner` with the declaring named type go/types reports
 * (after promotion); an interface method (dispatch) or a member without a
 * named owner gets none.
 */
export function toolchainLibrary(
  r: GoResolver,
  link: GraphLink,
): LibraryTarget | undefined {
  const data = link.data as
    | { tc?: ToolchainFact; builtinName?: boolean }
    | undefined;
  const fact = data?.tc;
  if (!fact) return undefined;
  // A method of the predeclared `error` interface (C-17): its owner.
  if (fact.b && fact.l?.[0] === "builtin" && fact.l[1]?.includes("."))
    return libraryTarget(
      r,
      { ecosystem: "go-std" },
      "builtin",
      fact.l[1],
      "declaring-owner",
    );
  if (fact.b)
    return link.kind === "calls" &&
      data?.builtinName &&
      BUILTIN_FUNCTIONS.has(link.targetName)
      ? libraryTarget(
          r,
          { ecosystem: "go-std" },
          "builtin",
          link.targetName,
          "declared-builtin",
        )
      : undefined;
  // A method of a standard-library interface is its static callee (C-17):
  // the interface that declares it. Other interfaces' methods are dispatch.
  if (
    !fact.l ||
    (fact.c === "iface" && fact.l[2] !== "std") ||
    fact.c === "typeparam"
  )
    return undefined;
  const [unit, symbol, cls] = fact.l;
  if (!symbol || !unit) return undefined;
  const info = r.files.get(link.file);
  const origin: LibraryOrigin =
    cls === "std"
      ? { ecosystem: "go-std" }
      : ((info && originOf(r, info, unit)) ?? { ecosystem: "go" });
  if (origin.ecosystem !== (cls === "std" ? "go-std" : "go")) return undefined;
  return libraryTarget(
    r,
    origin,
    unit,
    symbol,
    symbol.includes(".") ? "declaring-owner" : "import-binding",
  );
}
