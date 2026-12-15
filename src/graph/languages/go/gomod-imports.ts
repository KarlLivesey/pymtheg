// SPDX-License-Identifier: MIT
/** Where an imported Go package comes from: checkout directories or a library. */
import {
  type GoModule,
  type GoProjectLayout,
  type GoReplacement,
  joinDirectory,
  moduleOf,
  within,
} from "./gomod-layout.js";
import {
  compareVersions,
  parseVersion,
  prunedGraph,
} from "./gomod-versions.js";
import { unique } from "./resolver-types.js";
import { stdTable } from "./stdlib.js";

/**
 * The modules that may provide an import path's package, as the go command
 * finds them from the importing directory's own module (checked with Go
 * 1.27.4):
 * - its main module(s) (the importer's module, or every `use`d module of a
 *   go.work listing it), each for the directory below it that is not inside
 *   another, nested module;
 * - every module the main modules require, through its replacement (a
 *   go.work replace before the modules' own; a version-specific one of the
 *   selected version before an unversioned one). A `replace` of a module
 *   that is not required does nothing ("replaced but not required"); with a
 *   main module before module graph pruning (go < 1.17) a dependency may
 *   still require it, so it is then a possibility, never proven. A local
 *   replacement counts only when its directory has a captured go.mod (Go
 *   fails reading it otherwise); an unreplaced module comes from the module
 *   cache (outside), unless the package lies in a main module nested under
 *   it (a module's zip leaves nested modules out).
 * Whether a provider really has the package (a directory with a buildable
 * file) is for the caller to decide: two that have it are an ambiguous
 * import, which Go rejects.
 */
/** Shared answers (`directoryOfImport` keeps them): read only. */
export interface ImportProvider {
  /** The module path. */
  readonly path: string;
  /** Possible project directories of the package in this module. */
  readonly directories: readonly string[];
  /**
   * Not proven: the package may come from outside the project (module cache,
   * a destination outside it, or no captured go.mod at the replacement), or
   * the module may not be in the build at all. Several `directories` without
   * this: which captured replacement applies is unproven (a candidate set).
   */
  readonly uncertain: boolean;
  /** A main module of the build requires this module path. */
  readonly required?: boolean;
  /** A `replace` applies, so the package is not the required module version. */
  readonly replaced?: boolean;
  /** A destination of the module is a directory inside the project. */
  readonly local?: boolean;
  /**
   * The selected version, when proven (required, not replaced, see
   * `selectedVersion`), and the main go.mod that states it.
   */
  readonly version?: string;
  readonly versionSource?: string;
}
export interface ImportDestinations {
  /** Every possible project directory of the package (all providers). */
  readonly directories: readonly string[];
  /** A possible destination is outside the project, or one is not proven. */
  readonly outside: boolean;
  readonly providers: readonly ImportProvider[];
  /** Every main module has module graph pruning (go 1.17 or later). */
  readonly pruned?: boolean;
}

/**
 * Answers by layout, importing module and import path: the importing
 * directory decides nothing but its module, and a layout is not changed
 * once read. Callers only read the answers.
 */
const destinationsMemo = new WeakMap<
  GoProjectLayout,
  Map<string, ImportDestinations>
>();

export function directoryOfImport(
  layout: GoProjectLayout,
  importerDirectory: string,
  importPath: string,
): ImportDestinations {
  const own = moduleOf(layout, importerDirectory);
  if (!own) return { directories: [], outside: true, providers: [] };
  let memo = destinationsMemo.get(layout);
  if (!memo)
    destinationsMemo.set(
      layout,
      (memo = new Map<string, ImportDestinations>()),
    );
  const key = `${own.directory}\u0000${importPath}`;
  let found = memo.get(key);
  if (!found)
    memo.set(key, (found = importDestinations(layout, own, importPath)));
  return found;
}

/** Only these paths can match, in the same order as sorted module paths. */
function* modulePrefixes(importPath: string) {
  for (
    let slash = importPath.indexOf("/");
    slash !== -1;
    slash = importPath.indexOf("/", slash + 1)
  )
    yield importPath.slice(0, slash);
  yield importPath;
}

function importDestinations(
  layout: GoProjectLayout,
  own: GoModule,
  importPath: string,
): ImportDestinations {
  const workspace = layout.workspaces.find(
    (item) =>
      within(own.directory, item.directory) &&
      item.uses.includes(own.directory),
  );
  const mains = workspace
    ? layout.modules.filter((module) =>
        workspace.uses.includes(module.directory),
      )
    : [own];
  // The version Go selects: the maximum required version across the build's main
  // modules (since Go 1.17 the main go.mod lists every dependency at its selected
  // version, and a build whose requirements were raised fails until it does).
  // Not proven (undefined) when no main module requires the path, when a version
  // cannot be parsed, when another captured go.mod requires a higher version
  // (the main requirement is then stale and selection may be higher), or when a
  // main module's `go` directive is absent or below 1.17 (before graph pruning
  // the main go.mod need not list indirect requirements).
  const pruned = mains.every((main) => prunedGraph(main.go));
  const selectedVersion = (path: string): string | undefined => {
    if (!pruned || workspace?.outside) return undefined;
    let best: string | undefined;
    for (const main of mains) {
      const version = main.requires.get(path);
      if (version === undefined) continue;
      if (!parseVersion(version)) return undefined;
      if (best === undefined || compareVersions(version, best) > 0)
        best = version;
    }
    if (best === undefined) return undefined;
    for (const module of layout.modules) {
      if (mains.includes(module)) continue;
      const version = module.requires.get(path);
      if (
        version !== undefined &&
        (!parseVersion(version) || compareVersions(version, best) > 0)
      )
        return undefined;
    }
    return best;
  };
  // The replacements of one path from one source (a go.work, or the main modules):
  // a version-specific replacement of the selected version wins over an
  // unversioned one, whatever their order; with the version unproven, every
  // replacement that could apply is a candidate.
  // A destination outside the project (the module cache): a replacement with no
  // directory, so it is kept as a candidate.
  const cache = (path: string): GoReplacement => ({ path });
  const pick = (items: GoReplacement[]): GoReplacement[] => {
    if (!items.length) return [];
    const plain = items.filter((item) => item.version === undefined);
    const versioned = items.filter((item) => item.version !== undefined);
    if (!versioned.length) return plain;
    const selected = selectedVersion(items[0]!.path);
    if (selected === undefined)
      // Without a plain replacement the package may come from the module cache.
      return plain.length
        ? [...plain, ...versioned]
        : [...versioned, cache(items[0]!.path)];
    const hit = versioned.filter((item) => item.version === selected);
    return hit.length ? hit : plain;
  };
  const byPath = (items: GoReplacement[]) => {
    const out = new Map<string, GoReplacement[]>();
    for (const item of items)
      out.set(item.path, [...(out.get(item.path) ?? []), item]);
    return out;
  };
  const fromMains = byPath(mains.flatMap((main) => main.replacements));
  const fromWork = byPath(workspace?.replacements ?? []);
  const matches = (path: string) =>
    importPath === path || importPath.startsWith(`${path}/`);
  const below = (root: string, path: string) =>
    joinDirectory(root, importPath.slice(path.length + 1) || ".");
  const providers: ImportProvider[] = [];
  // The main modules: the package's directory, unless a nested module owns it.
  for (const main of mains) {
    if (!matches(main.path)) continue;
    const directory = below(main.directory, main.path);
    if (directory !== undefined && moduleOf(layout, directory) === main)
      providers.push({
        path: main.path,
        directories: [directory],
        uncertain: false,
      });
  }
  // Vendor mode (no go.work): every other package is `vendor/<path>`, if
  // vendor/modules.txt lists it; Go fails the import otherwise.
  if (!workspace && own.vendored) {
    const module = own.vendored.get(importPath);
    const directory = joinDirectory(own.directory, `vendor/${importPath}`);
    if (!providers.length && module !== undefined && directory !== undefined)
      providers.push({
        path: module,
        directories: [directory],
        uncertain: false,
        required: true,
      });
    return {
      directories: unique(providers.flatMap((item) => item.directories)),
      outside: false,
      providers,
      pruned,
    };
  }
  // The modules the main modules require (or, before pruning, may require),
  // through their replacements.
  const mainPaths = new Set(mains.map((main) => main.path));
  for (const path of modulePrefixes(importPath)) {
    if (mainPaths.has(path)) continue;
    const required = mains.some((main) => main.requires.has(path));
    if (!required && !fromMains.has(path) && !fromWork.has(path)) continue;
    // Replaced but not required: not in the build (Go: "replaced but not
    // required"), unless an unlisted dependency may require it.
    if (!required && pruned) continue;
    // A go.work replacement of a path overrides the modules' replacements of
    // the same path (or version); when none of its replacements applies, the
    // modules' replacements still do.
    const work = pick(fromWork.get(path) ?? []);
    const replaced = work.length ? work : pick(fromMains.get(path) ?? []);
    const roots = replaced.length ? replaced : [cache(path)];
    const directories: string[] = [];
    let uncertain = !required;
    const local = roots.some(
      (root) => root.directory !== undefined || root.filesystem,
    );
    let version: string | undefined;
    let versionSource: string | undefined;
    // In a workspace another module's requirement can raise the selected
    // version: only one that every requiring workspace module names is proven.
    const agreed =
      !workspace ||
      new Set(
        layout.modules
          .filter((module) => workspace.uses.includes(module.directory))
          .map((module) => module.requires.get(path))
          .filter((version) => version !== undefined),
      ).size <= 1;
    if (required && !replaced.length && agreed) {
      version = selectedVersion(path);
      const main = mains.find(
        (item) => version !== undefined && item.requires.get(path) === version,
      );
      versionSource = main
        ? main.directory
          ? `${main.directory}/go.mod`
          : "go.mod"
        : undefined;
      if (versionSource === undefined) version = undefined;
    }
    for (const root of roots) {
      if (root.directory === undefined) {
        // The module cache: a main module nested under this module's path
        // holds the package, and the module's zip leaves it out.
        if (
          mains.some(
            (main) => main.path.startsWith(`${path}/`) && matches(main.path),
          )
        )
          continue;
        uncertain = true;
        continue;
      }
      // Go reads the replacement's go.mod; without one the build fails.
      if (
        !layout.modules.some((module) => module.directory === root.directory)
      ) {
        uncertain = true;
        continue;
      }
      const directory = below(root.directory, path);
      if (directory === undefined) {
        uncertain = true;
        continue;
      }
      // A directory inside a module nested below the replacement is not part
      // of this module.
      const owner = moduleOf(layout, directory);
      if (owner && owner.directory !== root.directory) continue;
      directories.push(directory);
    }
    if (directories.length || uncertain)
      providers.push({
        path,
        directories: unique(directories),
        uncertain,
        required,
        ...(replaced.length ? { replaced: true } : {}),
        ...(local ? { local: true } : {}),
        ...(version !== undefined && versionSource !== undefined
          ? { version, versionSource }
          : {}),
      });
  }
  return {
    directories: unique(providers.flatMap((item) => item.directories)),
    outside: providers.some((item) => item.uncertain),
    providers,
    pruned,
  };
}

/**
 * Whether an import path is a standard-library package: one `go list std`
 * lists in the generated table (importable packages only), or `unsafe`,
 * which the Go specification defines. A package of a newer Go release than
 * the table's is not proven, so it is withheld.
 */
export const standardPackage = (path: string) =>
  path === "unsafe" || stdTable().hasPackage(path);

/** Where an imported package outside the checkout comes from. */
export interface LibraryOrigin {
  ecosystem: "go" | "go-std";
  /** The providing module, with `version` when that is proven. */
  module?: string;
  version?: string;
  versionSource?: string;
  /** The module's source, which states the package name, is not downloaded. */
  notDownloaded?: true;
}

/**
 * The library an import path names, from the importing directory, or
 * undefined when the package is (or may be) checkout code or its origin is
 * not proven. Standard library: the first element has no dot, the path is
 * a standard-library package (`standardPackage`), and no module of the
 * checkout provides or declares the path. A
 * dependency: some module of the build provides it, every destination is
 * outside the project (the module cache, or a `replace` to another module
 * path or to a directory outside the project), and the importer's module
 * is not vendored (its vendor directory has captured files, which Go builds
 * instead). The version only when one module provides it, unreplaced, at a
 * proven selected version. `import "C"` is cgo, not a package.
 */
export function libraryOrigin(
  layout: GoProjectLayout,
  importerDirectory: string,
  importPath: string,
  vendored: (moduleDirectory: string) => boolean,
): LibraryOrigin | undefined {
  if (importPath === "C" || !importPath) return undefined;
  const first = importPath.split("/")[0]!;
  // Module paths and checkout directories can nest in different orders.
  // A requirement on a parent does not prove a nested module's version.
  let declared: string | undefined;
  for (const { path } of layout.modules)
    if (path.length > (declared?.length ?? 0) && within(importPath, path))
      declared = path;
  const destinations = directoryOfImport(layout, importerDirectory, importPath);
  if (!first.includes(".")) {
    if (
      declared ||
      !standardPackage(importPath) ||
      destinations.providers.length
    )
      return undefined;
    return { ecosystem: "go-std" };
  }
  const own = moduleOf(layout, importerDirectory);
  if (!own || vendored(own.directory)) return undefined;
  const workspace = layout.workspaces.find(
    (item) =>
      within(own.directory, item.directory) &&
      item.uses.includes(own.directory),
  );
  if (workspace && vendored(workspace.directory)) return undefined;
  const { providers, pruned } = destinations;
  if (!providers.length) return undefined;
  if (
    providers.some((provider) => provider.local || provider.directories.length)
  )
    return undefined;
  // In a pruned build a module no main module requires is not in it.
  if (pruned && !providers.some((provider) => provider.required))
    return undefined;
  const only = providers.length === 1 ? providers[0]! : undefined;
  // A separate main module can use the published copy of a checkout module,
  // including its subpackages. Require that exact module as the sole provider.
  if (
    declared &&
    (!only?.version ||
      only.path !== declared ||
      // Go's ZeroPseudoVersion stands in for a local replacement.
      /^v\d+\.0\.0-00010101000000-000000000000$/.test(only.version) ||
      importPath
        .split("/")
        .some((part) => part === "internal" || part === "vendor"))
  )
    return undefined;
  return only?.version !== undefined && only.versionSource !== undefined
    ? {
        ecosystem: "go",
        module: only.path,
        version: only.version,
        versionSource: only.versionSource,
      }
    : { ecosystem: "go" };
}
