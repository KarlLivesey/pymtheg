// SPDX-License-Identifier: MIT
// One manifest's dependency edges: its `[patch]`/`[replace]` overrides and
// each dependency's binding, manifest, conditions and registry facts.
import { derivedLock } from "./cargo-derived-lock.js";
import { scopedKey } from "./dependency-source.js";
import { posix as p } from "node:path";
import { table, type TomlTable } from "./toml.js";
import type { cargoSources } from "./cargo-sources.js";
import type { Dependency } from "./cargo.js";
import {
  defaultString,
  dependencyTables,
  exactVersion,
  replacementPackage,
  string,
  strings,
  type ManifestDoc,
} from "./cargo-manifest.js";
import {
  lockKey,
  lockedPackage,
  registryImplementations,
  unlockedSourcesFixed,
  withConfigOverrides,
  type ConfigOverrides,
  type LockFiles,
  type RegistryScope,
} from "./cargo-lock.js";

type DirectorySource = ReturnType<ReturnType<typeof cargoSources>>;

/** Whether a crate's dependency graph, and its library graph, are known. */
export type CrateKnowledge = { known: boolean; libraryKnown: boolean };
export type ManifestOverride = { name: string; path?: string | undefined };

/** The `[patch]` and `[replace]` entries of a manifest and its workspace root. */
export function manifestOverrides(
  doc: ManifestDoc,
  workspaceDoc: ManifestDoc | undefined,
  knowledge: CrateKnowledge,
): ManifestOverride[] {
  const overrides: ManifestOverride[] = [];
  for (const source of [
    doc,
    ...(workspaceDoc && workspaceDoc !== doc ? [workspaceDoc] : []),
  ]) {
    if (
      source.value?.patch !== undefined &&
      (!table(source.value.patch) ||
        Object.values(table(source.value.patch)!).some(
          (group) => !table(group),
        ))
    )
      knowledge.libraryKnown = false;
    if (source.value?.replace !== undefined && !table(source.value.replace))
      knowledge.libraryKnown = false;
    for (const entries of Object.values(table(source.value?.patch) ?? {}))
      for (const [alias, v] of Object.entries(table(entries) ?? {}))
        overrides.push({
          name: string(table(v)?.package) ?? alias,
          path:
            string(table(v)?.path) === undefined
              ? undefined
              : p.join(source.dir, string(table(v)!.path)!, "Cargo.toml"),
        });
    for (const [id, v] of Object.entries(table(source.value?.replace) ?? {})) {
      const name = replacementPackage(id);
      if (!name) {
        knowledge.libraryKnown = false;
        continue;
      }
      overrides.push({
        name,
        path:
          string(table(v)?.path) === undefined
            ? undefined
            : p.join(source.dir, string(table(v)!.path)!, "Cargo.toml"),
      });
    }
    if (
      source.value?.patch !== undefined ||
      source.value?.replace !== undefined
    )
      knowledge.known = false;
  }
  return overrides;
}

export type DependencyScope = {
  doc: ManifestDoc;
  value: TomlTable;
  /** The package name. */
  name: string;
  workspace: { doc?: ManifestDoc | undefined; known: boolean };
  ws: TomlTable | undefined;
  docs: readonly ManifestDoc[];
  byPath: ReadonlyMap<string, ManifestDoc>;
  memberSource: DirectorySource;
  workspaceSource: DirectorySource;
  lockPath: string;
  lock: LockFiles;
  overrides: readonly ManifestOverride[];
  config: ConfigOverrides;
  registry: RegistryScope;
  knowledge: CrateKnowledge;
};

/** Each dependency's edges, and the crate names bound in normal and build code. */
export function dependencyEdges(scope: DependencyScope): {
  maps: { normal: Map<string, string>; build: Map<string, string> };
  edges: Dependency[];
} {
  const {
    doc,
    value,
    name,
    workspace,
    ws,
    docs,
    byPath,
    memberSource,
    workspaceSource,
    lockPath,
    lock,
    overrides,
    config,
    registry: registryScope,
    knowledge,
  } = scope;
  const maps = {
      normal: new Map<string, string>(),
      build: new Map<string, string>(),
    },
    edges: Dependency[] = [];
  for (const group of dependencyTables(value))
    for (const [alias, raw] of Object.entries(group.values)) {
      let fields = table(raw),
        requirement =
          typeof raw === "string" ? raw : string(table(raw)?.version),
        origin = doc,
        conditions = group.condition ? [group.condition] : [];
      const memberFeatures = strings(fields?.features) ?? [];
      if (typeof raw !== "string" && !fields) {
        knowledge.known = false;
        conditions.push("?dependency");
      }
      if (fields?.workspace !== undefined) {
        const inheritedValue =
          fields.workspace === true && workspace.known
            ? table(ws?.dependencies)?.[alias]
            : undefined;
        const inheritedFields = table(inheritedValue);
        requirement =
          typeof inheritedValue === "string"
            ? inheritedValue
            : string(inheritedFields?.version);
        if (
          inheritedValue === undefined ||
          (typeof inheritedValue !== "string" && !inheritedFields)
        ) {
          knowledge.known = false;
          conditions.push("?workspace-dependency");
        }
        // Cargo allows optional/features on the member; source path/package
        // belong to the workspace dependency definition.
        fields = {
          ...(inheritedFields ?? {}),
          ...(fields.optional === undefined
            ? {}
            : { optional: fields.optional }),
        };
        if (workspace.doc) origin = workspace.doc;
      }
      if (
        fields?.optional !== undefined &&
        typeof fields.optional !== "boolean"
      ) {
        conditions.push("?optional");
        knowledge.known = false;
      }
      if (fields?.optional === true) {
        const features = table(value.features) ?? {};
        const named = Object.entries(features)
          .filter(([, v]) => strings(v)?.includes("dep:" + alias))
          .map(([k]) => k);
        if (!named.length && features[alias] === undefined) named.push(alias);
        conditions.push(
          named.length
            ? `any(${named.map((n) => `feature=${JSON.stringify(n)}`).join(",")})`
            : "?optional:" + alias,
        );
      }
      for (const key of ["path", "package"] as const)
        if (fields?.[key] !== undefined && typeof fields[key] !== "string") {
          conditions.push("?dependency-" + key);
          knowledge.known = false;
        }
      if (!workspace.known) conditions.push("?workspace");
      const packageName = string(fields?.package) ?? alias;
      const alternatives = overrides.filter((o) => o.name === packageName);
      if (alternatives.length) conditions.push("?manifest-override");
      const depPath = string(fields?.path),
        direct =
          depPath === undefined
            ? ""
            : p.join(origin.dir, depPath, "Cargo.toml");
      let targets = [
        ...new Set([
          direct,
          ...alternatives.flatMap((o) => (o.path ? [o.path] : [])),
          ...(!workspace.known || alternatives.some((o) => !o.path)
            ? docs
                .filter(
                  (d) => string(table(d.value?.package)?.name) === packageName,
                )
                .map((d) => d.path)
            : []),
        ]),
      ];
      const defaultRegistry =
        workspace.known &&
        (fields?.package === undefined || typeof fields.package === "string") &&
        !["path", "git", "registry", "registry-index"].some(
          (k) => fields?.[k] !== undefined,
        );
      const member = memberSource(fields),
        root =
          workspaceSource === memberSource ? member : workspaceSource(fields);
      const vendor =
        member.directory === undefined && root.directory === undefined
          ? undefined
          : member.directory === root.directory &&
              member.identity === root.identity
            ? member.directory
            : null;
      const exact = exactVersion(requirement);
      const selectedPackage =
        !alternatives.length &&
        (vendor || (defaultRegistry && requirement && vendor === undefined))
          ? lockedPackage(
              lock,
              lockPath,
              name,
              packageName,
              requirement,
              member.identity ?? (defaultRegistry ? "crates-io" : undefined),
            )
          : undefined;
      const selected = string(selectedPackage?.version);
      const registry: {
        registryVersion?: string;
        libraryVersion?: string;
        libraryVersionSource?: string;
        registryRequirement?: string;
      } =
        defaultRegistry && !alternatives.length && vendor === undefined
          ? selected
            ? {
                registryVersion: selected,
                // A version derived from the local cache selects the source
                // to read; it is not a fact the checkout states.
                ...(derivedLock(lock.locks.get(lockPath))
                  ? {}
                  : {
                      libraryVersion: selected,
                      libraryVersionSource: lockPath,
                    }),
              }
            : requirement &&
                (!lock.locks.has(lockPath) ||
                  derivedLock(lock.locks.get(lockPath)))
              ? { registryRequirement: requirement }
              : {}
          : {};
      // The lock entry's checksum pins the registry source it names, read
      // through this workspace's own lockfile.
      const sourceKey =
        registry.registryVersion &&
        typeof selectedPackage?.checksum === "string"
          ? scopedKey(lockPath, lockKey(packageName, registry.registryVersion))
          : undefined;
      const macroRegistry = withConfigOverrides(
        config,
        selectedPackage
          ? registryImplementations(registryScope, selectedPackage)
          : registry.registryRequirement &&
              [
                memberSource(fields, packageName),
                workspaceSource(fields, packageName),
              ].every(
                (source) =>
                  source.identity === "crates-io" &&
                  source.directory === undefined,
              )
            ? {
                implementations: [],
                // A crates.io release's dependencies also come from crates.io.
                // Unlocked dependencies cannot rule out an applicable override.
                registryOnly:
                  overrides.length === 0 &&
                  [
                    memberSource(fields, null),
                    workspaceSource(fields, null),
                  ].every(
                    (source) =>
                      source.identity === "crates-io" &&
                      source.directory === undefined,
                  ),
                ...(unlockedSourcesFixed(config) && knowledge.libraryKnown
                  ? {
                      unlocked: {
                        excluded: [
                          ...new Set(overrides.map((o) => o.name)),
                        ].sort(),
                      },
                    }
                  : {}),
              }
            : undefined,
        packageName,
      );
      if (vendor !== undefined) {
        const version =
          selected ??
          (!lock.locks.has(lockPath) && fields?.git === undefined
            ? exact
            : undefined);
        const candidates =
          typeof vendor === "string" && !p.isAbsolute(vendor) && version
            ? docs.filter((d) => {
                const relative = p.relative(vendor, d.dir);
                const pkg = table(d.value?.package);
                return (
                  !!relative &&
                  relative !== ".." &&
                  !relative.includes("/") &&
                  pkg?.name === packageName &&
                  pkg.version === version
                );
              })
            : [];
        if (candidates.length === 1 && !alternatives.length)
          targets = [candidates[0]!.path];
        else conditions.push("?directory-source");
      }
      const version =
        !registry.libraryVersion && exact && !alternatives.length
          ? { libraryVersion: exact, libraryVersionSource: origin.path }
          : {};
      const features = [
        ...new Set([...memberFeatures, ...(strings(fields?.features) ?? [])]),
      ];
      for (const path of targets) {
        const target = byPath.get(path);
        if (path && !target?.value) {
          knowledge.known = false;
          conditions = [...conditions, "?dependency-manifest"];
        }
        let binding = alias;
        if (fields?.package === undefined && target?.value) {
          const lib = table(target.value.lib),
            packageValue = table(target.value.package);
          const inferred = defaultString(
            lib,
            "name",
            string(packageValue?.name) ?? alias,
          );
          if (inferred === undefined) {
            conditions = [...conditions, "?dependency-name"];
            knowledge.known = false;
          } else binding = inferred;
        }
        binding = binding.replace(/-/g, "_");
        const map = group.kind === "build" ? maps.build : maps.normal,
          previous = map.get(binding);
        map.set(
          binding,
          previous === undefined || previous === path ? path : "",
        );
        edges.push({
          name: binding,
          manifest: path,
          kind: group.kind,
          conditions: [...conditions],
          packageName,
          ...(features.length ? { features } : {}),
          ...(macroRegistry ? { macroRegistry } : {}),
          ...(vendor !== undefined
            ? {}
            : { ...registry, ...version, ...(sourceKey ? { sourceKey } : {}) }),
        });
      }
    }
  return { maps, edges };
}
