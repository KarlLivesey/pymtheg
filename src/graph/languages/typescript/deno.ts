// SPDX-License-Identifier: MIT
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import type { ContextFile } from "../../types.js";
import {
  checkoutPath,
  exclusions,
  mapFile,
  protocol,
  read,
  record,
  relative,
  relativeTo,
  workspaceMembership,
} from "./deno-config.js";
import {
  installedImportPaths,
  linkedExportPath,
  packageName,
  selfExportPath,
  type SelfExports,
} from "./deno-packages.js";

const denoConfigNames = ["deno.json", "deno.jsonc"] as const;
const denoConfigVariants = ["deno.*.json", "deno.*.jsonc"] as const;
export const denoConfigPatterns = [...denoConfigNames, ...denoConfigVariants];
const variantName = /^deno\..+\.jsonc?$/;
export const importMapNames = [
  "import_map.json",
  "import-map.json",
  "importMap.json",
  "import_map.jsonc",
  "import-map.jsonc",
] as const;

export function denoImportSyntax(literal: ts.StringLiteralLike): boolean {
  const parent = literal.parent;
  if (!parent) return false;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isCallExpression(parent) && isDynamicImportCallee(parent.expression))
  );
}

/**
 * A selected snapshot specifier or undefined if Deno's route is unverified.
 *
 * `configOwned` tells whether a TypeScript or JavaScript config owns a
 * checkout file. Such a file that the governing Deno config excludes is
 * analysed by that config's route: its written specifier is kept when no
 * Deno map that can apply to it binds the specifier. Deno still runs an
 * excluded file under its config, and a workspace member inherits its
 * root's map, so every captured config in the file's ancestor directories
 * is checked, with each named variant. A binding there, an unreadable
 * config or a scope whose reach is not modelled would give the two
 * applicable configs different answers, so the answer is withheld (C-69).
 * An enclosing config must exclude the file itself or recognise the
 * governing config as one of its workspace members. A governing config
 * below the checkout root also needs a captured default Deno config at the
 * checkout root.
 */
export function denoImports(
  contexts: readonly ContextFile[],
  configOwned: (path: string) => boolean = () => false,
  selfExports?: SelfExports,
) {
  const byPath = new Map(contexts.map((item) => [item.path, item]));
  const mapNames: readonly string[] = importMapNames;
  const configNames: readonly string[] = denoConfigNames;
  type MapFile = NonNullable<ReturnType<typeof mapFile>> & {
    root: string;
    config: boolean;
    excluded: ReturnType<typeof exclusions>;
    workspaceMember: ReturnType<typeof workspaceMembership>;
  };
  const configurations = new Map<
    string,
    { variants: ContextFile[]; standalone: ContextFile[] }
  >();
  for (const file of contexts) {
    const name = posix.basename(file.path);
    const standalone = mapNames.includes(name);
    const variant = variantName.test(name);
    if (!standalone && !variant && !configNames.includes(name)) continue;
    const root = posix.dirname(file.path);
    let choices = configurations.get(root);
    if (!choices)
      configurations.set(root, (choices = { variants: [], standalone: [] }));
    if (variant) choices.variants.push(file);
    else if (standalone) choices.standalone.push(file);
  }
  const denoExportNames = new Set<string>();
  const opaqueDenoPackages = new Set<string>();
  /** C-99: every captured Deno config's `name`, whatever it exports. */
  const denoNames = new Set<string>();
  /** C-99: a Deno config other than the root default sets nodeModulesDir. */
  let nodeModulesDirElsewhere = false;
  let customPackageConditions = false;
  function readMap(
    file: ContextFile,
    root: string,
    config: boolean,
  ): MapFile | null {
    let source = file;
    let data = read(file);
    if (config && selfExports) {
      // Deno package exports take precedence over package.json self-exports.
      if (typeof data?.name === "string" && data.exports !== undefined)
        denoExportNames.add(data.name);
      if (typeof data?.name === "string") denoNames.add(data.name);
      const isRootDefault =
        root === "." &&
        file ===
          configNames
            .map((name) => byPath.get(name))
            .find((item) => item !== undefined);
      if (!isRootDefault && (!data || data.nodeModulesDir !== undefined))
        nodeModulesDirElsewhere = true;
      if (
        data?.conditions !== undefined ||
        record(data?.compilerOptions)?.customConditions !== undefined
      )
        customPackageConditions = true;
      // A local link can introduce the same Deno package from outside the
      // snapshot. An unreadable config can also declare such a package.
      // Deno 2.9.8 reads the deprecated "patch" as "links" (and ignores it
      // when "links" is present); either one that is not an empty array
      // withholds the route.
      const linked = (value: unknown) =>
        value !== undefined && (!Array.isArray(value) || value.length > 0);
      if (!data || linked(data.links) || linked(data.patch))
        opaqueDenoPackages.add(root);
    }
    const excluded = config && data ? exclusions(data) : undefined;
    const workspaceMember =
      config && data
        ? workspaceMembership(data, (path) =>
            [...denoConfigNames, "package.json"].some(
              (name) =>
                byPath.get(posix.join(root, path, name))?.status === "clean",
            ),
          )
        : undefined;
    if (config && typeof data?.importMap === "string") {
      const reference = data.importMap;
      const path =
        !protocol(reference) && !reference.startsWith("/")
          ? checkoutPath(root, reference)
          : undefined;
      const captured = path === undefined ? undefined : byPath.get(path);
      if (!captured || data.imports !== undefined || data.scopes !== undefined)
        data = undefined;
      else {
        source = captured;
        data = read(captured);
      }
    } else if (config && data?.importMap !== undefined) data = undefined;
    const map = data && mapFile(source, data, config && source === file);
    return map ? { ...map, root, config, excluded, workspaceMember } : null;
  }
  const maps = new Map<string, (MapFile | null)[]>();
  const defaultConfigRoots = new Set<string>();
  // Discovery can be invoked with an explicit deno.jsonc even when the
  // default import-map route selects deno.json. Check both for exclusions.
  const alternateDefaults = new Map<string, MapFile | null>();
  for (const [root, { variants, standalone }] of configurations) {
    const [standard, alternate] = configNames
      .map((name) => byPath.get(posix.join(root, name)))
      .filter((file) => file !== undefined);
    if (standard) defaultConfigRoots.add(root);
    if (alternate) alternateDefaults.set(root, readMap(alternate, root, true));
    const configs = standard ? [standard, ...variants] : variants;
    maps.set(
      root,
      configs.length
        ? configs.map((file) => readMap(file, root, true))
        : standalone.length === 1
          ? [readMap(standalone[0]!, root, false)]
          : [null],
    );
  }
  const opaquePackageRoots = [...opaqueDenoPackages];
  // C-99 (provisional): the linked-provider route needs literal manual mode
  // in the checkout root's default Deno config and nowhere else.
  const rootDefault = configNames
    .map((name) => byPath.get(name))
    .find((item) => item !== undefined);
  const rootData = rootDefault && read(rootDefault);
  const manualMode =
    rootData?.nodeModulesDir === "manual" && !nodeModulesDirElsewhere;
  const owners = new Map<string, (MapFile | null)[] | undefined>();
  function owner(from: string) {
    if (owners.has(from)) return owners.get(from);
    let directory = posix.dirname(from);
    while (!maps.has(directory) && directory !== ".")
      directory = posix.dirname(directory);
    const found = maps.get(directory);
    owners.set(from, found);
    return found;
  }
  /** Every captured Deno config choice in `from`'s ancestor directories. */
  function enclosing(from: string): (MapFile | null)[] {
    const result: (MapFile | null)[] = [];
    for (let directory = posix.dirname(from); ; ) {
      result.push(...(maps.get(directory) ?? []));
      const alternate = alternateDefaults.get(directory);
      if (alternate !== undefined) result.push(alternate);
      if (directory === ".") return result;
      directory = posix.dirname(directory);
    }
  }
  /** The entry of `map` that binds `name` for `from`, if any. */
  function binding(map: MapFile, name: string, from: string) {
    const scopes = map.scoped
      .filter((scope) =>
        scope.prefix ? from.startsWith(scope.path) : from === scope.path,
      )
      .map((scope) => scope.entries);
    for (const entries of [...scopes, map.imports]) {
      const entry = entries.find(({ key, prefix }) =>
        prefix ? name.startsWith(key) : name === key,
      );
      if (entry) return entry;
    }
    return undefined;
  }
  const isExcluded = (map: MapFile, from: string) =>
    typeof map.excluded === "function" &&
    map.excluded(relativeTo(map.root, from)) &&
    configOwned(from);

  function unboundPackage(specifier: string, from: string): boolean {
    const governing = owner(from);
    return (
      !!governing?.length &&
      governing.every(
        (map) => map !== null && map.config && !isExcluded(map, from),
      ) &&
      enclosing(from).every(
        (map) =>
          map !== null &&
          !map.opaqueScopes &&
          map.excluded !== null &&
          map.workspaceMember !== null &&
          binding(map, specifier, from) === undefined &&
          !opaquePackageRoots.some(
            (root) =>
              root === map.root ||
              map.workspaceMember?.(relativeTo(map.root, root)),
          ),
      )
    );
  }

  function select(
    map: MapFile | null,
    specifier: string,
    from: string,
  ): string | undefined {
    if (!map) return undefined;
    const excluded = isExcluded(map, from);
    const name = relative(specifier)
      ? checkoutPath(posix.dirname(from), specifier)
      : specifier;
    if (name === undefined) return undefined;
    const unbound = () =>
      relative(specifier) || /^(?:npm|jsr|node):/.test(specifier)
        ? specifier
        : undefined;
    if (excluded) {
      const enclosingMaps = enclosing(from);
      // A binding in any config that can apply to the file: the Deno and
      // TypeScript routes can disagree.
      if (
        enclosingMaps.some(
          (other) => other !== null && binding(other, name, from) !== undefined,
        )
      )
        return undefined;
      // Deno started at the checkout root without a default config there
      // discovers a nested config's excluded files and resolves them
      // without that config's map. A nested proof needs a root config,
      // which the checks below then require to exclude the file or list
      // the governing directory as a workspace member.
      if (map.root !== "." && !defaultConfigRoots.has(".")) return unbound();
      return enclosingMaps.every((other) => {
        if (
          !other ||
          other.opaqueScopes ||
          other.excluded === null ||
          other.workspaceMember === null
        )
          return false;
        // Deno started above a non-member may discover its files despite
        // the local exclusion. Every enclosing config must also exclude it.
        return (
          !other.config ||
          other.excluded?.(relativeTo(other.root, from)) ||
          // Workspace discovery uses a member's default config. A named
          // variant on its own applies only when explicitly selected.
          (other.root !== map.root &&
            defaultConfigRoots.has(map.root) &&
            other.workspaceMember?.(relativeTo(other.root, map.root)))
        );
      })
        ? specifier
        : unbound();
    }
    const entry = binding(map, name, from);
    if (!entry) return unbound();
    if (entry.target === undefined) return undefined;
    const suffix = entry.prefix ? name.slice(entry.key.length) : "";
    if (
      entry.prefix &&
      ((entry.target !== "" && !entry.target.endsWith("/")) ||
        suffix.split("/").some((part) => part === "..") ||
        /[\\%?#]/.test(suffix))
    )
      return undefined;
    const target = entry.target + suffix;
    if (protocol(target)) return target;
    const path = posix.relative(posix.dirname(from), target);
    return relative(path) ? path : "./" + path;
  }
  return {
    active: maps.size > 0,
    selfExport(specifier: string, from: string): string | undefined {
      if (!selfExports || !maps.size) return undefined;
      const target =
        selfExportPath(specifier, from, selfExports, denoExportNames) ??
        (manualMode
          ? linkedExportPath(specifier, from, selfExports, denoNames)
          : undefined);
      return target !== undefined && unboundPackage(specifier, from)
        ? target
        : undefined;
    },
    installedTypeExport(specifier: string, from: string) {
      if (
        !manualMode ||
        customPackageConditions ||
        !selfExports?.installedProvider ||
        !selfExports.installedManifest ||
        !packageName.test(specifier) ||
        isBuiltin(specifier) ||
        denoNames.has(specifier) ||
        from.split("/").includes("node_modules") ||
        !unboundPackage(specifier, from)
      )
        return undefined;
      const provider = selfExports.installedProvider(
        posix.dirname(from),
        specifier,
      );
      if (!provider?.split("/").includes("node_modules")) return undefined;
      const manifest = selfExports.installedManifest(provider);
      return manifest === undefined
        ? undefined
        : installedImportPaths(provider, specifier, manifest);
    },
    select(specifier: string, from: string): string | undefined {
      if (!maps.size) return specifier;
      const choices = owner(from);
      if (!choices) return specifier;
      // Named Deno configs can be selected with --config. A definite route
      // must hold for every captured choice in the governing directory.
      const target = select(choices[0]!, specifier, from);
      return target !== undefined &&
        choices.every(
          (map, i) => i === 0 || select(map, specifier, from) === target,
        )
        ? target
        : undefined;
    },
  };
}
