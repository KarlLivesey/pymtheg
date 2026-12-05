// SPDX-License-Identifier: MIT
// Cargo.lock and Cargo config facts: the locked package a dependency selects,
// the registry-only closure of a locked package, and the config overrides
// that can replace a registry source.
import { posix as p } from "node:path";
import type { ContextFile } from "../../types.js";
import { readToml, table, type TomlTable } from "./toml.js";
import { matchesVersion } from "./cargo-requirement.js";
import { cargoSources, lockSource } from "./cargo-sources.js";
import type { MacroRegistry } from "./cargo.js";
import { exactVersion, string, strings } from "./cargo-manifest.js";

type Contexts = readonly Pick<ContextFile, "path" | "status" | "text">[];
type DirectorySource = ReturnType<ReturnType<typeof cargoSources>>;

/**
 * Captured Cargo configs that can replace a source: `open` when any can
 * replace any crate, and the package names a `[patch]` replaces.
 */
export type ConfigOverrides = { open: boolean; names: Set<string> };

// C-24: Cargo reads configuration from the directory it runs in and every
// ancestor, so a config anywhere in the checkout may apply to a build. Any
// captured config that sets `paths`, `[source]` or `[patch]`, or that cannot
// be read, leaves unlocked registry sources unestablished. A config `paths`
// or `[source]` (or an unreadable one) can replace any crate; a `[patch]`
// replaces the crates it names.
export function configOverrides(contexts: Contexts): ConfigOverrides {
  const overrides = { open: false, names: new Set<string>() };
  for (const c of contexts) {
    if (!/(?:^|\/)\.cargo\/config(?:\.toml)?$/.test(c.path)) continue;
    const value = c.status === "clean" ? readToml(c.text) : null;
    if (!value || value.paths !== undefined || value.source !== undefined)
      overrides.open = true;
    if (value?.patch === undefined) continue;
    const groups = table(value.patch);
    if (!groups) overrides.open = true;
    for (const group of Object.values(groups ?? {})) {
      const entries = table(group);
      if (!entries) overrides.open = true;
      for (const [alias, entry] of Object.entries(entries ?? {}))
        overrides.names.add(string(table(entry)?.package) ?? alias);
    }
  }
  return overrides;
}

export const unlockedSourcesFixed = (overrides: ConfigOverrides) =>
  !overrides.open && overrides.names.size === 0;

export const withConfigOverrides = (
  overrides: ConfigOverrides,
  found: Omit<MacroRegistry, "facade"> | undefined,
  facade: string,
): MacroRegistry | undefined =>
  found && {
    ...found,
    implementations: overrides.open
      ? []
      : found.implementations.filter((name) => !overrides.names.has(name)),
    registryOnly: found.registryOnly && unlockedSourcesFixed(overrides),
    facade: !overrides.open && !overrides.names.has(facade),
  };

/** A lock entry's key: what pins a registry package's source with its checksum. */
export const lockKey = (name: string, version: string) => `${name}@${version}`;

/** The captured lockfiles by path, and their packages by name (built on demand). */
export type LockFiles = {
  locks: Map<string, TomlTable | null>;
  indexes: Map<string, Map<string, TomlTable[]>>;
};

export const lockFiles = (contexts: Contexts): LockFiles => ({
  locks: new Map(
    contexts
      .filter((c) => p.basename(c.path) === "Cargo.lock")
      .map((c) => [c.path, c.status === "clean" ? readToml(c.text) : null]),
  ),
  indexes: new Map(),
});

export function lockIndex(
  lock: LockFiles,
  lockPath: string,
): Map<string, TomlTable[]> {
  let result = lock.indexes.get(lockPath);
  if (result) return result;
  result = new Map();
  lock.indexes.set(lockPath, result);
  const packages = lock.locks.get(lockPath)?.package;
  if (Array.isArray(packages))
    for (const row of packages) {
      const pkg = table(row),
        name = string(pkg?.name);
      if (!pkg || !name) continue;
      const entries = result.get(name) ?? [];
      entries.push(pkg);
      result.set(name, entries);
    }
  return result;
}

function lockDescriptors(owner: TomlTable): RegExpExecArray[] {
  return (strings(owner.dependencies) ?? [])
    .map((edge) => /^(\S+)(?: (\S+)(?: \((.+)\))?)?$/.exec(edge))
    .filter((edge): edge is RegExpExecArray => edge !== null);
}

export function lockedPackage(
  lock: LockFiles,
  lockPath: string,
  owner: string,
  name: string,
  requirement: string | undefined,
  identity: string | undefined,
): TomlTable | undefined {
  if (!identity) return;
  const owners = (lockIndex(lock, lockPath).get(owner) ?? []).filter(
    (t) => t.source === undefined,
  );
  if (owners.length !== 1) return;
  const descriptors = lockDescriptors(owners[0]!).filter(
    (edge) => edge[1] === name,
  );
  const candidates = (lockIndex(lock, lockPath).get(name) ?? []).filter(
    (t) =>
      typeof t.version === "string" &&
      lockSource(t.source) === identity &&
      (!requirement ||
        exactVersion(requirement) === t.version ||
        matchesVersion(requirement, t.version)) &&
      descriptors.some(
        (edge) =>
          (!edge[2] || edge[2] === t.version) &&
          (!edge[3] || lockSource(edge[3]) === identity),
      ),
  );
  if (candidates.length !== 1) return;
  const selected = candidates[0];
  if (
    identity.startsWith("git:") &&
    !/#(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(string(selected?.source) ?? "")
  )
    return;
  return selected;
}

/** One manifest's view of its lockfile's registry packages, with its caches. */
export type RegistryScope = {
  lock: LockFiles;
  lockPath: string;
  overrides: readonly { name: string }[];
  memberSource: DirectorySource;
  workspaceSource: DirectorySource;
  edges: Map<TomlTable, Map<string, TomlTable[] | null>>;
  closures: Map<TomlTable, boolean>;
};

function registryPackage(scope: RegistryScope, row: TomlTable): boolean {
  const source = string(row.source);
  const packageName = string(row.name);
  const identity = lockSource(source);
  if (
    !source ||
    !packageName ||
    !(identity === "crates-io" || identity?.startsWith("registry:"))
  )
    return false;
  if (scope.overrides.some((entry) => entry.name === packageName)) return false;
  const config = { "registry-index": source.replace(/^registry\+/, "") };
  return [
    scope.memberSource(config, packageName),
    scope.workspaceSource(config, packageName),
  ].every(
    (resolved) =>
      resolved.identity === identity && resolved.directory === undefined,
  );
}

function registryDependencies(
  scope: RegistryScope,
  row: TomlTable,
): Map<string, TomlTable[] | null> {
  const cached = scope.edges.get(row);
  if (cached) return cached;
  const byName = new Map<string, TomlTable[] | null>();
  const descriptors = lockDescriptors(row);
  if (
    row.dependencies !== undefined &&
    descriptors.length !== strings(row.dependencies)?.length
  )
    byName.set("", null);
  for (const edge of descriptors) {
    const [, name, version, source] = edge;
    const candidates = (
      lockIndex(scope.lock, scope.lockPath).get(name!) ?? []
    ).filter(
      (dep) =>
        (!version || version === dep.version) &&
        (!source ||
          source === dep.source ||
          (lockSource(source) !== undefined &&
            lockSource(source) === lockSource(dep.source))),
    );
    const previous = byName.get(name!);
    byName.set(
      name!,
      previous !== null &&
        candidates.length === 1 &&
        registryPackage(scope, candidates[0]!)
        ? [...(previous ?? []), candidates[0]!]
        : null,
    );
  }
  scope.edges.set(row, byName);
  return byName;
}

function registryOnly(scope: RegistryScope, row: TomlTable): boolean {
  const cached = scope.closures.get(row);
  if (cached !== undefined) return cached;
  // Registry packages cannot build with a dependency cycle.
  scope.closures.set(row, false);
  const result = [...registryDependencies(scope, row).values()].every(
    (dependencies) =>
      dependencies !== null &&
      dependencies.every((dependency) => registryOnly(scope, dependency)),
  );
  scope.closures.set(row, result);
  return result;
}

export function registryImplementations(
  scope: RegistryScope,
  row: TomlTable,
): Omit<MacroRegistry, "facade"> | undefined {
  if (!registryPackage(scope, row)) return;
  return {
    implementations: [...registryDependencies(scope, row)]
      .filter(([, registry]) => registry !== null)
      .map(([name]) => name)
      .sort(),
    registryOnly: registryOnly(scope, row),
  };
}
