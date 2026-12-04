// SPDX-License-Identifier: MIT
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import type { ContextFile } from "../../types.js";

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

const relative = (path: string) => /^\.\.?(?:\/|$)/.test(path);
const protocol = (path: string) => /^[a-z][a-z+.-]*:/i.test(path);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function read(file: ContextFile) {
  if (file.status !== "clean") return undefined;
  const parsed = ts.parseConfigFileTextToJson(file.path, file.text);
  return parsed.error ? undefined : record(parsed.config);
}

/** Keep checkout paths distinct from external URLs and absolute host paths. */
function checkoutPath(directory: string, path: string): string | undefined {
  if (/[\\%?#]/.test(path)) return undefined;
  const result = posix.join(directory, path);
  if (result === "." || result === "./") return "";
  return result !== ".." && !result.startsWith("../") ? result : undefined;
}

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

interface SelfExports {
  /** An unreadable package still ends the nearest-manifest search. */
  manifests: ReadonlyMap<string, Record<string, unknown> | undefined>;
  hasSource: (path: string) => boolean;
  /**
   * C-99 (provisional): the physical checkout directory Deno's manual
   * `node_modules` lookup proves for a package name from a directory, or
   * undefined when absent or unverified. Only installed analysis has one.
   */
  installedProvider?: (directory: string, name: string) => string | undefined;
  installedManifest?: (directory: string) => string | undefined;
}

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const safeExportPath = (path: string, wildcard = false) =>
  path
    .split("/")
    .every(
      (part) =>
        (wildcard ? /^[\w.@+*-]+$/ : /^[\w.@+-]+$/).test(part) &&
        part !== "." &&
        part !== ".." &&
        part.toLowerCase() !== "node_modules",
    );

/** The exact export wins, then the longest pattern prefix and suffix. */
function exportTarget(exports: Record<string, unknown>, subpath: string) {
  const keys = Object.keys(exports);
  if (
    keys.some(
      (key) =>
        key !== "." &&
        (!key.startsWith("./") ||
          !safeExportPath(key.slice(2), true) ||
          key.indexOf("*") !== key.lastIndexOf("*")),
    )
  )
    return undefined;
  if (Object.hasOwn(exports, subpath)) return exports[subpath];
  let best: { key: string; prefix: number; capture: string } | undefined;
  for (const key of keys) {
    const prefix = key.indexOf("*");
    if (prefix < 0 || subpath.length < key.length) continue;
    const suffix = key.slice(prefix + 1);
    if (
      !subpath.startsWith(key.slice(0, prefix)) ||
      !subpath.endsWith(suffix) ||
      (best &&
        (prefix < best.prefix ||
          (prefix === best.prefix && key.length <= best.key.length)))
    )
      continue;
    best = {
      key,
      prefix,
      capture: subpath.slice(prefix, subpath.length - suffix.length),
    };
  }
  if (!best) return undefined;
  const value = exports[best.key];
  return typeof value === "string"
    ? value.replaceAll("*", () => best.capture)
    : undefined;
}

// The default import routes can consider these conditions. A branch before
// `import` under any of them needs a separate proof of type agreement.
const importConditions = new Set([
  "default",
  "deno",
  "node",
  "node-addons",
  "module",
  "module-sync",
  "import",
  "types",
  "browser",
]);

/** The explicitly paired runtime and type entries of a default ESM export. */
function installedImportPaths(
  directory: string,
  specifier: string,
  text: string,
) {
  let manifest: Record<string, unknown> | undefined;
  try {
    manifest = record(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    return undefined;
  }
  if (manifest?.name !== specifier) return undefined;
  const exports = record(manifest.exports);
  const entry = exports && record(exportTarget(exports, "."));
  if (
    !entry ||
    Object.keys(entry).find((key) => importConditions.has(key)) !== "import"
  )
    return undefined;
  const selected = record(entry.import);
  if (!selected || Object.keys(selected).join(",") !== "types,default")
    return undefined;
  const { types, default: runtime } = selected;
  if (
    typeof types !== "string" ||
    !types.startsWith("./") ||
    !safeExportPath(types.slice(2)) ||
    !/\.d\.(?:ts|mts|cts)$/.test(types) ||
    typeof runtime !== "string" ||
    !runtime.startsWith("./") ||
    !safeExportPath(runtime.slice(2)) ||
    !/\.(?:js|mjs|cjs)$/.test(runtime)
  )
    return undefined;
  return {
    types: posix.join(directory, types),
    runtime: posix.join(directory, runtime),
  };
}

/** A string source export of `manifest` (in `directory`) for `specifier`. */
function packageExportPath(
  directory: string,
  manifest: Record<string, unknown> | undefined,
  name: string,
  specifier: string,
  hasSource: (path: string) => boolean,
): string | undefined {
  const subpath = "." + specifier.slice(name.length);
  if (subpath !== "." && !safeExportPath(subpath.slice(2))) return undefined;
  const exports = record(manifest?.exports);
  if (!exports) return undefined;
  const target = exportTarget(exports, subpath);
  if (
    typeof target !== "string" ||
    !target.startsWith("./") ||
    !safeExportPath(target.slice(2)) ||
    !/\.(?:ts|tsx|mts)$/.test(target) ||
    /\.d\.(?:ts|mts)$/.test(target)
  )
    return undefined;
  const path = posix.join(directory, target);
  return hasSource(path) ? path : undefined;
}

/**
 * C-99 (provisional): a package that Deno's manual `node_modules` lookup
 * finds through a link to a captured checkout package. The installed
 * lookup must prove the directory, and its captured manifest must carry
 * the package's name and a string source export.
 */
function linkedExportPath(
  specifier: string,
  from: string,
  { manifests, hasSource, installedProvider }: SelfExports,
  denoNames: ReadonlySet<string>,
): string | undefined {
  // Deno applies its config to checkout modules, never to an npm package's
  // own files; their imports keep their existing route (C-99 audit).
  if (
    !installedProvider ||
    isBuiltin(specifier) ||
    from.split("/").includes("node_modules")
  )
    return undefined;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : parts[0]!;
  if (!packageName.test(name) || denoNames.has(name)) return undefined;
  let directory = posix.dirname(from);
  while (!manifests.has(directory) && directory !== ".")
    directory = posix.dirname(directory);
  // The importing package's own name is the self-export route.
  if (manifests.get(directory)?.name === name) return undefined;
  const provider = installedProvider(posix.dirname(from), name);
  if (provider === undefined) return undefined;
  const manifest = manifests.get(provider);
  if (manifest?.name !== name) return undefined;
  return packageExportPath(provider, manifest, name, specifier, hasSource);
}

function selfExportPath(
  specifier: string,
  from: string,
  { manifests, hasSource }: SelfExports,
  denoExportNames: ReadonlySet<string>,
): string | undefined {
  let directory = posix.dirname(from);
  while (!manifests.has(directory) && directory !== ".")
    directory = posix.dirname(directory);
  const manifest = manifests.get(directory);
  const name = manifest?.name;
  if (typeof name !== "string" || !packageName.test(name)) return undefined;
  if (
    denoExportNames.has(name) ||
    isBuiltin(specifier) ||
    (specifier !== name && !specifier.startsWith(name + "/"))
  )
    return undefined;
  return packageExportPath(directory, manifest, name, specifier, hasSource);
}

interface Mapping {
  prefix: boolean;
  key: string;
  target: string | undefined;
}

function mappings(input: unknown, base: string): Mapping[] | undefined {
  const object = input === undefined ? {} : record(input);
  if (!object) return undefined;
  const result: Mapping[] = [];
  for (const [key, raw] of Object.entries(object)) {
    if (!key) continue;
    const name = relative(key) ? checkoutPath(base, key) : key;
    if (name === undefined) continue;
    const prefix = key.endsWith("/");
    // Deno's inline maps expand a package root mapping to its subpaths too.
    const target =
      typeof raw === "string"
        ? relative(raw)
          ? checkoutPath(base, raw)
          : protocol(raw)
            ? raw
            : undefined
        : undefined;
    result.push({ key: name, prefix, target });
  }
  return result.sort((a, b) => b.key.length - a.key.length);
}

/**
 * The path segments an `exclude` entry may use: `**`, or names of ASCII
 * letters, digits and `._@+~-` with `*` and `?` wildcards. Deno 2.9.8 was
 * checked on every form this module reads (evidence/c-69): it rejects a
 * list with `**` inside a segment, rejects `https://`, and treats spaces,
 * colons, brackets, braces, escapes, empty segments and `.` or `..`
 * segments in ways this module does not model.
 */
const excludeSegment = /^(?:\*\*|[A-Za-z0-9._@+~*?-]+)$/;

/** One exclusion entry as path segments, or undefined outside the subset. */
function excludeSegments(entry: string): string[] | undefined {
  let path = entry.startsWith("./") ? entry.slice(2) : entry;
  if (path.endsWith("/")) path = path.slice(0, -1);
  if (!path) return undefined;
  const parts = path.split("/");
  return parts.every(
    (part) =>
      excludeSegment.test(part) &&
      part !== "." &&
      part !== ".." &&
      (part === "**" || !part.includes("**")),
  )
    ? parts
    : undefined;
}

/**
 * Whether a segment pattern matches one path segment. `*` and `?` match
 * code points within the segment. A wildcard at the start never matches a
 * leading `.`, as in Deno (`pkg/*.ts` leaves `pkg/.setup.ts`).
 */
function segmentMatches(pattern: string, name: string): boolean {
  if (/^[*?]/.test(pattern) && name.startsWith(".")) return false;
  const source = pattern
    .replace(/[.+^$()|\\[\]{}]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${source}$`, "u").test(name);
}

/**
 * Whether `parts` matches `path` or one of its ancestor directories. `**`
 * matches zero or more segments and does not enter a directory whose name
 * starts with `.`. A final bare `*` or `**` matches fewer dot names than
 * Deno's, which only keeps those files on Deno's route.
 */
function excludes(parts: readonly string[], path: readonly string[]) {
  const match = (i: number, j: number): boolean => {
    if (j === parts.length) return true;
    if (parts[j] === "**")
      return (
        match(i, j + 1) ||
        (i < path.length && !path[i]!.startsWith(".") && match(i + 1, j))
      );
    return (
      i < path.length &&
      segmentMatches(parts[j]!, path[i]!) &&
      match(i + 1, j + 1)
    );
  };
  return match(0, 0);
}

/**
 * A config's top-level `exclude` list as a path test relative to the config
 * directory. Undefined means there is no exclusion, and null means the
 * config cannot supply exclusion evidence. Deno applies `exclude` to
 * file discovery for its subcommands. It still resolves imports through
 * that config when it reaches an excluded file (C-69).
 *
 * Each entry is a checkout path with an optional leading `./` and one
 * optional trailing `/`, made of the segments `excludeSegment` allows. An
 * entry matches a file or any of its ancestor directories. A negated entry
 * can re-include files, and an entry outside the subset may make Deno
 * reject the list or read it differently. Either one means the whole list
 * excludes nothing here, whatever its other entries say.
 */
function exclusions(
  data: Record<string, unknown>,
): ((path: string) => boolean) | undefined | null {
  if (data.include !== undefined) return null;
  const list = data.exclude;
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) return null;
  const patterns: string[][] = [];
  for (const entry of list) {
    const parts =
      typeof entry === "string" && !entry.startsWith("!")
        ? excludeSegments(entry)
        : undefined;
    if (!parts) return null;
    patterns.push(parts);
  }
  return patterns.length
    ? (path) => {
        const segments = path.split("/");
        return patterns.some((parts) => excludes(parts, segments));
      }
    : undefined;
}

/** Literal directories and a final directory "*" are the supported members. */
function workspaceMembership(
  data: Record<string, unknown>,
  hasManifest: (path: string) => boolean,
): ((path: string) => boolean) | null | undefined {
  const workspace = data.workspace;
  if (workspace === undefined) return undefined;
  const object = record(workspace);
  const members =
    object && Object.keys(object).length === 1 ? object.members : workspace;
  if (!Array.isArray(members)) return null;
  const exact = new Set<string>();
  const wildcards = new Set<string>();
  for (const member of members) {
    const parts =
      typeof member === "string" ? excludeSegments(member) : undefined;
    if (!parts || parts.includes("node_modules")) return null;
    const wildcard = parts.at(-1) === "*";
    const directories = wildcard ? parts.slice(0, -1) : parts;
    if (directories.some((part) => /[*?]/.test(part))) return null;
    const path = directories.join("/") || ".";
    const entries = wildcard ? wildcards : exact;
    if (entries.has(path) || (!wildcard && !hasManifest(path))) return null;
    entries.add(path);
  }
  if ([...exact].some((path) => wildcards.has(posix.dirname(path))))
    return null;
  return (path) =>
    exact.has(path) ||
    (!posix.basename(path).startsWith(".") &&
      wildcards.has(posix.dirname(path)));
}

function mapFile(
  file: ContextFile,
  data: Record<string, unknown>,
  inline: boolean,
) {
  const base = posix.dirname(file.path);
  const entries = (input: unknown) => {
    const result = mappings(input, base);
    if (inline && result) {
      const keys = new Set(result.map(({ key }) => key));
      for (const { key, prefix, target } of [...result])
        if (
          !prefix &&
          target &&
          /^(?:npm|jsr):/.test(target) &&
          !keys.has(key + "/")
        )
          result.push({ key: key + "/", prefix: true, target: target + "/" });
      result.sort((a, b) => b.key.length - a.key.length);
    }
    return result;
  };
  const imports = entries(data.imports);
  const scopes = data.scopes === undefined ? {} : record(data.scopes);
  if (!imports || !scopes) return undefined;
  const scoped = [];
  /**
   * A scope whose reach this module does not model: Deno also applies `/`,
   * `file:///` and bare relative keys to checkout files. Remote scopes
   * cover only remote modules.
   */
  let opaqueScopes = false;
  for (const [scope, value] of Object.entries(scopes)) {
    const path = relative(scope) ? checkoutPath(base, scope) : undefined;
    if (path === undefined) {
      if (!/^https?:/i.test(scope)) opaqueScopes = true;
      continue;
    }
    const entriesForScope = entries(value);
    if (!entriesForScope) return undefined;
    scoped.push({
      path,
      prefix: scope.endsWith("/"),
      entries: entriesForScope,
    });
  }
  scoped.sort((a, b) => b.path.length - a.path.length);
  return { imports, scoped, opaqueScopes };
}

/** A checkout path relative to a config directory that contains it. */
const relativeTo = (root: string, from: string) =>
  root === "." ? from : from.slice(root.length + 1);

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
