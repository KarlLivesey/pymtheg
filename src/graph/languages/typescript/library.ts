// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import type { GraphFile, LibraryTarget } from "../../types.js";
import {
  type DependencyInputs,
  dependencyRealpath,
  readDependency,
} from "../../dependency-inputs.js";
import {
  declaredSymbol,
  inModuleAugmentation,
  mappedMemberOwner,
  moduleExportsOwner,
  inlineMemberName,
} from "./library-declarations.js";
import {
  bundledLibraryUnit,
  dependencyFields,
  dependencyValues,
  exactVersion,
  libraryKey,
  localDependency,
  packageUnit,
  registryDependency,
  registryUnit,
  storableName,
  type Unit,
} from "./library-units.js";
import { fromVirtual, LIB_ROOT } from "./project.js";
import {
  dependencyFromCatalog,
  type Manifest,
  type WorkspaceCatalogs,
} from "./workspace.js";

export {
  bundledLibraryUnit,
  importedTarget,
  libraryKey,
  packageUnit,
  storableName,
} from "./library-units.js";

/** Declaration ownership and importer version facts, shared across programs. */
export function libraryReader(
  manifests: readonly Manifest[],
  files: readonly GraphFile[],
  workspaceRoots: ReadonlySet<string>,
  workspaceBoundaries: ReadonlySet<string>,
  workspaceCatalogs: WorkspaceCatalogs,
  inputs?: DependencyInputs,
) {
  const directories = new Map(
    manifests.map((item) => [posix.dirname(item.path), item]),
  );
  const packageNames = new Set(manifests.map(({ json }) => json.name));
  const chains = new Map<string, readonly Manifest[]>();
  const scopes = new Map<string, string>();
  const manifestChain = (directory: string): readonly Manifest[] => {
    const previous = chains.get(directory);
    if (previous) return previous;
    const here = directories.get(directory);
    const boundary =
      directory === "." ||
      directory === "/" ||
      workspaceBoundaries.has(directory);
    const parentDirectory = posix.dirname(directory);
    const parent = boundary ? [] : manifestChain(parentDirectory);
    const result = here ? [here, ...parent] : parent;
    chains.set(directory, result);
    scopes.set(directory, boundary ? directory : scopes.get(parentDirectory)!);
    return result;
  };
  const nearest = (path: string) => {
    for (
      let directory = posix.dirname(path);
      ;
      directory = posix.dirname(directory)
    ) {
      const manifest = directories.get(directory);
      if (manifest || directory === "." || directory === "/") return manifest;
    }
  };
  /** Whether the installed `@types/*` package that `path` finds is a stub: the
   * package it was for has types of its own, and the compiler leaves it out
   * (`"typings": null`, as `getAutomaticTypeDirectiveNames` reads it). */
  const stubs = new Map<string, boolean | undefined>();
  const isTypeStub = (path: string, name: string): boolean => {
    if (!inputs) return false;
    for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
      const file = posix.join(dir, "node_modules", name, "package.json");
      if (!stubs.has(file)) {
        const text = readDependency(inputs, file);
        let stub: boolean | undefined;
        if (text !== undefined)
          try {
            stub =
              (JSON.parse(text) as { typings?: unknown } | null)?.typings ===
              null;
          } catch {
            stub = false;
          }
        stubs.set(file, stub);
      }
      const known = stubs.get(file);
      if (known !== undefined) return known;
      if (dir === "." || dir === "/") return false;
    }
  };
  /**
   * The `@types/*` packages the manifests above `path` declare, as type
   * directive names (`@types/node` -> `node`): the compiler includes each
   * installed one automatically when `types` is not set.
   */
  const declaredTypePackages = (path: string) => {
    const names = new Set<string>();
    for (const owner of manifestChain(posix.dirname(path)))
      for (const field of dependencyFields) {
        const value = owner.json[field];
        if (!value || typeof value !== "object") continue;
        for (const [name, version] of Object.entries(value))
          if (
            name.startsWith("@types/") &&
            typeof version === "string" &&
            version.length > 0 &&
            !isTypeStub(path, name)
          )
            names.add(name.slice("@types/".length));
      }
    return names;
  };
  const expectsNode = (path: string) => declaredTypePackages(path).has("node");
  // A captured implementation remains project code. A declaration-only
  // package needs installation, type-package or importer dependency evidence.
  const implemented = new Set<Manifest>();
  for (const { path } of files) {
    if (/\.d\.(?:ts|mts|cts)$/.test(path)) continue;
    const manifest = nearest(path);
    if (manifest) implemented.add(manifest);
  }
  const declarationUnits = new WeakMap<
    ts.SourceFile,
    { unit: Unit; dependency?: Manifest } | null
  >();
  const declarations = new WeakMap<ts.Declaration, LibraryTarget | null>();
  const qualifiedKeys = new WeakMap<
    LibraryTarget,
    ts.Symbol | ts.Declaration
  >();
  const exportedOwners = new WeakMap<ts.SourceFile, ReadonlySet<string>>();
  const installedUnits = new Map<string, Unit | undefined>();
  function installedUnit(path: string): Unit | undefined {
    if (!inputs || !path.split("/").includes("node_modules")) return undefined;
    const real = dependencyRealpath(inputs, path);
    if (real === undefined) return undefined;
    const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(
      real.slice(real.lastIndexOf("/node_modules/") + 1),
    );
    if (!match) return undefined;
    const root =
      real.slice(0, real.lastIndexOf("/node_modules/") + 1) + match[0];
    if (!installedUnits.has(root)) {
      const versionSource = root + "package.json";
      let unit: Unit | undefined;
      try {
        const { name, version } = JSON.parse(
          readDependency(inputs, versionSource) ?? "null",
        ) as {
          name?: unknown;
          version?: unknown;
        };
        if (typeof name === "string") {
          const canonical = name.startsWith("@types/")
            ? name.slice(7).replace(/^([^_]+)__(.+)$/, "@$1/$2")
            : name;
          unit =
            name === "@types/node"
              ? { ecosystem: "node", unit: "globals" }
              : registryUnit(`npm:${canonical}`);
          if (unit) {
            unit.installedRoot = root;
            if (typeof version === "string" && storableName(version))
              unit.pin = { version, versionSource };
          }
        }
      } catch {
        // An installed declaration without a readable package identity cannot name a unit.
      }
      installedUnits.set(root, unit);
    }
    return installedUnits.get(root);
  }

  function sourceUnit(source: ts.SourceFile) {
    if (!source.isDeclarationFile) return undefined;
    if (declarationUnits.has(source))
      return declarationUnits.get(source) ?? undefined;
    const path = fromVirtual(source.fileName);
    const manifest = path !== undefined ? nearest(path) : undefined;
    const declared = manifest?.json.name;
    let result: Unit | undefined;
    let dependency: Manifest | undefined;
    if (source.fileName.startsWith(`${LIB_ROOT}/`))
      result = bundledLibraryUnit(source.fileName);
    else if (path !== undefined && (result = installedUnit(path))) {
      // The declaration is in the installed package identified by its own manifest.
    } else if (
      manifest &&
      typeof declared === "string" &&
      manifest.path !== "package.json" &&
      !workspaceRoots.has(posix.dirname(manifest.path)) &&
      manifest.path.split("/").includes("node_modules") &&
      declared.startsWith("@types/")
    ) {
      const name = declared
        .slice("@types/".length)
        .replace(/^([^_]+)__(.+)$/, "@$1/$2");
      result =
        name === "node"
          ? { ecosystem: "node", unit: "globals" }
          : packageUnit(`npm:${name}`);
    } else if (
      manifest &&
      typeof declared === "string" &&
      !declared.startsWith("@types/") &&
      manifest.path !== "package.json" &&
      !implemented.has(manifest) &&
      !workspaceRoots.has(posix.dirname(manifest.path))
    ) {
      const segments = manifest.path.split("/");
      const installed = segments.includes("node_modules");
      result = packageUnit(
        `${installed && segments.includes("jsr.io") ? "jsr" : "npm"}:${declared}`,
      );
      dependency = installed ? undefined : manifest;
    }
    const identity = result
      ? { unit: result, ...(dependency && { dependency }) }
      : undefined;
    declarationUnits.set(source, identity ?? null);
    return identity;
  }

  function targetOf(
    declaration: ts.Declaration,
    unit: Unit,
    checker: ts.TypeChecker,
  ): LibraryTarget | undefined {
    if (declarations.has(declaration))
      return declarations.get(declaration) ?? undefined;
    const bundled =
      unit.ecosystem === "typescript-lib" || unit.ecosystem === "dom";
    const ambient = ts.findAncestor(
      declaration,
      (node) => ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name),
    ) as ts.ModuleDeclaration | undefined;
    const builtin =
      unit.ecosystem === "node" && ambient && packageUnit(ambient.name.text);
    const source = declaration.getSourceFile();
    const identity = declaredSymbol(declaration, bundled);
    const qualify =
      unit.installedRoot &&
      unit.ecosystem === "npm" &&
      !ambient &&
      ts.isExternalModule(source) &&
      identity?.member &&
      (identity.literal ||
        (identity.namedOwner?.parent === source &&
          !moduleExportsOwner(
            checker,
            source,
            identity.namedOwner,
            exportedOwners,
          )));
    const target: LibraryTarget | undefined = qualify
      ? qualifiedTarget(declaration, unit, identity.symbol, checker)
      : identity && storableName(identity.symbol)
        ? {
            ecosystem: unit.ecosystem,
            unit:
              builtin && builtin.ecosystem === "node"
                ? builtin.unit
                : unit.unit,
            symbol: identity.symbol,
            ...unit.pin,
            evidence: identity.member
              ? "declaring-owner"
              : !bundled &&
                  (!!ambient ||
                    ts.isExternalModule(declaration.getSourceFile()))
                ? "import-binding"
                : "declared-builtin",
          }
        : undefined;
    declarations.set(declaration, target ?? null);
    return target;
  }

  function qualifiedTarget(
    declaration: ts.Declaration,
    unit: Unit,
    name: string,
    checker: ts.TypeChecker,
  ): LibraryTarget | undefined {
    const path = fromVirtual(declaration.getSourceFile().fileName);
    const physical = path && inputs && dependencyRealpath(inputs, path);
    const root = unit.installedRoot;
    if (!physical || !root || !physical.startsWith(root)) return undefined;
    const module = physical
      .slice(root.length)
      .replaceAll("%", "%25")
      .replaceAll(":", "%3A");
    const symbol = `${module}:${name}`;
    if (!module || !storableName(symbol)) return undefined;
    const target: LibraryTarget = {
      ecosystem: unit.ecosystem,
      unit: unit.unit,
      symbol,
      ...unit.pin,
      evidence: "declaring-owner",
    };
    const member = (declaration as ts.NamedDeclaration).name;
    qualifiedKeys.set(
      target,
      (member && checker.getSymbolAtLocation(member)) ?? declaration,
    );
    return target;
  }

  return {
    declaredTypePackages,
    expectsNode,
    isNodeTypeFile(path: string) {
      return (
        nearest(path)?.json.name === "@types/node" ||
        installedUnit(path)?.ecosystem === "node"
      );
    },
    forImporter(path: string) {
      const manifest = nearest(path);
      const directory = posix.dirname(path);
      const chain = manifestChain(directory);
      const root = scopes.get(directory)!;
      const catalog = workspaceCatalogs.get(root);
      const capturedDependency = (name: string, value: unknown) =>
        typeof value === "string"
          ? dependencyFromCatalog(catalog, name, value)
          : undefined;
      const dependency = (name: string) => {
        for (const owner of chain) {
          const values = dependencyValues(owner, name);
          if (values.some((value) => typeof value === "string" && value.length))
            return { owner, values };
        }
        return undefined;
      };
      const npmRoute = (
        unit: Unit,
        declared: NonNullable<ReturnType<typeof dependency>>,
      ) => {
        const entries = declared.values.map((raw) => {
          const value = capturedDependency(unit.unit, raw);
          if (!value) return undefined;
          const route = registryDependency(unit.unit, value);
          if (!route) return undefined;
          const source =
            typeof raw === "string" && raw.startsWith("catalog:")
              ? catalog!.source
              : declared.owner.path;
          return { ...route, source };
        });
        const [first, ...rest] = entries;
        if (!first || rest.some((entry) => entry?.unit !== first.unit))
          return undefined;
        const pin =
          first.rangeKnown &&
          first.range.length <= 256 &&
          exactVersion.test(first.range) &&
          rest.every(
            (entry) =>
              entry?.rangeKnown &&
              entry.range === first.range &&
              entry.source === first.source,
          )
            ? { version: first.range, versionSource: first.source }
            : undefined;
        return {
          ...unit,
          unit: first.unit,
          ...(first.alias &&
            rest.every((entry) => entry?.alias) && { registry: true as const }),
          ...(pin && { pin }),
        };
      };
      const routes = new Map<string, readonly Unit[]>();
      const declaredDependencies = new Map<Manifest, boolean>();
      function declarationUnit(source: ts.SourceFile): Unit | undefined {
        const identity = sourceUnit(source);
        if (!identity?.dependency) return identity?.unit;
        if (manifest === identity.dependency) return undefined;
        const dependency = identity.dependency;
        let outside = declaredDependencies.get(dependency);
        if (outside === undefined) {
          const values = chain.flatMap((owner) =>
            dependencyValues(owner, identity.unit.unit),
          );
          outside =
            values.length > 0 &&
            values.every((raw) => {
              const value = capturedDependency(identity.unit.unit, raw);
              return (
                !!value &&
                registryDependency(identity.unit.unit, value)?.unit ===
                  identity.unit.unit
              );
            });
          declaredDependencies.set(dependency, outside);
        }
        return outside ? identity.unit : undefined;
      }
      return {
        /** The manifests around the file: all that an importer's answers
         * take from the file they are for. */
        manifests: chain.map(({ path }) => path).join("\0"),
        commonJs:
          path.endsWith(".cjs") ||
          (path.endsWith(".js") && manifest?.json.type !== "module"),
        declarationUnit,
        installedUnit(source: ts.SourceFile) {
          const path = fromVirtual(source.fileName);
          return path === undefined ? undefined : installedUnit(path);
        },
        targetOf,
        preferOriginalDeclarations(
          declarations: ts.Declaration[],
          checker: ts.TypeChecker,
        ) {
          const augmentations = new Map<ts.Declaration, Unit>();
          for (const declaration of declarations) {
            const unit = declarationUnit(declaration.getSourceFile());
            if (unit?.installedRoot && inModuleAugmentation(declaration))
              augmentations.set(declaration, unit);
          }
          if (!augmentations.size) return declarations;
          const symbolOf = (declaration: ts.Declaration) => {
            const name = (declaration as ts.NamedDeclaration).name;
            const symbol = name && checker.getSymbolAtLocation(name);
            return symbol && checker.getMergedSymbol(symbol);
          };
          const originals = new Map<Unit, Set<ts.Symbol>>();
          for (const declaration of declarations) {
            if (augmentations.has(declaration)) continue;
            const unit = declarationUnit(declaration.getSourceFile());
            if (!unit?.installedRoot) continue;
            const symbol = symbolOf(declaration);
            if (!symbol || !targetOf(declaration, unit, checker)) continue;
            const symbols = originals.get(unit) ?? new Set<ts.Symbol>();
            symbols.add(symbol);
            originals.set(unit, symbols);
          }
          // One checker symbol can have both its original declaration and
          // contributions under the same package's augmentation syntax.
          // Keep the original's identity. Members declared only in the
          // augmentation and declarations in other packages still contribute.
          return declarations.filter((declaration) => {
            const unit = augmentations.get(declaration);
            const symbols = unit && originals.get(unit);
            const symbol = symbols && symbolOf(declaration);
            return !symbol || !symbols?.has(symbol);
          });
        },
        inlineMemberTarget(
          declaration: ts.Declaration,
          unit: Unit,
          checker: ts.TypeChecker,
        ) {
          if (!unit.installedRoot) return undefined;
          const name = inlineMemberName(declaration, checker);
          return name && qualifiedTarget(declaration, unit, name, checker);
        },
        /** A mapped member: the top-level alias of its mapping, with the key. */
        mappedMemberTarget(
          receiver: ts.Type,
          name: string,
          checker: ts.TypeChecker,
        ): LibraryTarget | undefined {
          const alias = mappedMemberOwner(checker, receiver, name);
          if (!alias) return undefined;
          const source = alias.getSourceFile();
          const unit = alias.parent === source && declarationUnit(source);
          if (!unit) return undefined;
          const symbol = `${alias.name.text}.${name}`;
          if (unit.installedRoot && unit.ecosystem === "npm")
            return ts.isExternalModule(source)
              ? qualifiedTarget(alias, unit, symbol, checker)
              : undefined;
          return storableName(symbol)
            ? {
                ecosystem: unit.ecosystem,
                unit: unit.unit,
                symbol,
                ...unit.pin,
                evidence: "declaring-owner",
              }
            : undefined;
        },
        targetKey(target: LibraryTarget) {
          return qualifiedKeys.get(target) ?? libraryKey(target);
        },
        typePackageUnredirected(specifier: string) {
          const unit = registryUnit(specifier);
          if (!unit) return false;
          const declared = dependency(unit.unit);
          return !declared || npmRoute(unit, declared)?.unit === unit.unit;
        },
        importUnits(specifier: string): readonly Unit[] {
          if (routes.has(specifier)) return routes.get(specifier)!;
          const unit = packageUnit(specifier);
          let result: Unit[] = [];
          if (unit) {
            const explicit = /^(?:node|npm|jsr):/.test(specifier);
            if (explicit) result = [unit];
            else if (unit.ecosystem === "node") {
              const npm = registryUnit(specifier);
              const declared = npm && dependency(npm.unit);
              const outside = npm && declared && npmRoute(npm, declared);
              result = declared ? (outside ? [unit, outside] : []) : [unit];
            } else {
              const declared = dependency(unit.unit);
              const outside = declared && npmRoute(unit, declared);
              if (outside) result = [outside];
            }
          }
          routes.set(specifier, result);
          return result;
        },
        localPackage(unit: Unit) {
          return (
            unit.ecosystem !== "node" &&
            !unit.registry &&
            (packageNames.has(unit.unit) ||
              chain.some((owner) =>
                dependencyValues(owner, unit.unit).some((value) =>
                  localDependency(capturedDependency(unit.unit, value)),
                ),
              ))
          );
        },
      };
    },
  };
}
