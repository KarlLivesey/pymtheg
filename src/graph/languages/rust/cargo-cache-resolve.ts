// SPDX-License-Identifier: MIT
// Cargo's offline choice made without Cargo, from the local registry cache:
// each requirement takes the highest cached version that meets it and offers
// the features asked of it, and each chosen package's own normal and build
// dependencies follow, with the optional ones its enabled features turn on.
// The result is written as a Cargo.lock (cargo-derived-lock.ts uses it when
// Cargo is missing or cannot resolve).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { ContextFile } from "../../types.js";
import {
  dependencyTables,
  type ManifestDoc,
  string,
  strings,
  workspaceFor,
} from "./cargo-manifest.js";
import { matchesVersion } from "./cargo-requirement.js";
import { readToml, table, type TomlTable } from "./toml.js";

type Context = Pick<ContextFile, "path" | "status" | "text">;
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";

export type Listing = {
  /** Package name -> versions with a cached archive, highest first. */
  versions: Map<string, string[]>;
  /** Archive path by `name@version`. */
  archives: Map<string, { cache: string; index: string }>;
};

/** The registry cache's archives, read once per call. */
export function cacheListing(home: string): Listing {
  const versions = new Map<string, string[]>();
  const archives = new Map<string, { cache: string; index: string }>();
  let indexes: string[] = [];
  try {
    indexes = readdirSync(join(home, "registry", "cache")).sort();
  } catch {
    // No cache: nothing to derive from.
  }
  for (const index of indexes) {
    let files: string[];
    try {
      files = readdirSync(join(home, "registry", "cache", index));
    } catch {
      continue;
    }
    for (const file of files) {
      const m = /^(.+)-(\d+\.\d+\.\d+(?:[-+][^/]*)?)\.crate$/.exec(file);
      if (!m) continue;
      const key = `${m[1]}@${m[2]}`;
      if (archives.has(key)) continue;
      archives.set(key, {
        cache: join(home, "registry", "cache", index, file),
        index,
      });
      versions.set(m[1]!, [...(versions.get(m[1]!) ?? []), m[2]!]);
    }
  }
  for (const list of versions.values()) list.sort(compareVersions).reverse();
  return { versions, archives };
}

function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.split("+")[0]!.split(/-(.*)/s);
    return { nums: core!.split(".").map(Number), pre: pre ?? "" };
  };
  const x = parse(a),
    y = parse(b);
  for (let i = 0; i < 3; i++)
    if (x.nums[i] !== y.nums[i]) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

type Request = {
  name: string;
  requirement: string;
  features: string[];
  defaults: boolean;
};
type Chosen = {
  name: string;
  version: string;
  checksum: string;
  manifest: TomlTable;
  features: Set<string>;
  deps: string[];
};

/** One dependency table entry as a registry request, or undefined. */
export function request(
  alias: string,
  value: TomlTable | string,
  workspaceDeps: TomlTable | undefined,
): Request | undefined {
  let entry: TomlTable = typeof value === "string" ? { version: value } : value;
  if (entry.workspace === true) {
    const inherited = workspaceDeps?.[alias];
    const base =
      typeof inherited === "string"
        ? { version: inherited }
        : (table(inherited) ?? undefined);
    if (!base) return undefined;
    entry = {
      ...base,
      features: [
        ...(strings(base.features) ?? []),
        ...(strings(entry.features) ?? []),
      ],
    };
  }
  if (
    entry.path !== undefined ||
    entry.git !== undefined ||
    entry.registry !== undefined
  )
    return undefined;
  const requirement = string(entry.version);
  if (!requirement) return undefined;
  return {
    name: string(entry.package) ?? alias,
    requirement,
    features: strings(entry.features) ?? [],
    defaults:
      entry["default-features"] !== false && entry.default_features !== false,
  };
}

/** The lock for one workspace root, or null when nothing is cached. */
export function fallbackLock(
  root: string,
  contexts: readonly Context[],
  home: string,
  listing: Listing,
): string | null {
  const docs: ManifestDoc[] = contexts
    .filter((c) => posix.basename(c.path) === "Cargo.toml")
    .map((c) => ({
      path: c.path,
      dir: posix.dirname(c.path),
      value: c.status === "clean" ? readToml(c.text) : null,
    }));
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const rootDoc = byPath.get(root);
  const workspaceDeps = table(table(rootDoc?.value?.workspace)?.dependencies);
  const members = docs.filter((doc) => {
    if (!table(doc.value?.package)) return false;
    const ws = workspaceFor(doc, docs, byPath);
    return (ws.doc?.path ?? doc.path) === root;
  });
  const chosen = new Map<string, Chosen>();
  const pick = (r: Request, depth: number): Chosen | undefined => {
    for (const version of listing.versions.get(r.name) ?? []) {
      if (!matchesVersion(r.requirement, version)) continue;
      const archive = listing.archives.get(`${r.name}@${version}`);
      const source =
        archive && sourceManifest(home, archive.index, r.name, version);
      if (!archive || !source) continue;
      const features = table(source.features) ?? {};
      const optional = optionalDeps(source);
      if (r.features.some((f) => !(f in features) && !optional.has(f)))
        continue;
      const key = `${r.name}@${version}`;
      let found = chosen.get(key);
      if (!found) {
        found = {
          name: r.name,
          version,
          checksum: checksumOf(archive.cache),
          manifest: source,
          features: new Set(),
          deps: [],
        };
        chosen.set(key, found);
      }
      const before = found.features.size;
      enable(found, [...(r.defaults ? ["default"] : []), ...r.features]);
      if ((before === 0 || found.features.size !== before) && depth < 64)
        follow(found, depth + 1);
      return found;
    }
    return undefined;
  };
  const follow = (pkg: Chosen, depth: number) => {
    const enabledDeps = activeOptional(pkg);
    for (const { values, kind } of dependencyTables(pkg.manifest)) {
      if (kind === "dev") continue;
      for (const [alias, value] of Object.entries(values)) {
        const t = table(value);
        if (t?.optional === true && !enabledDeps.has(alias)) continue;
        const r = request(
          alias,
          typeof value === "string" ? value : (t ?? {}),
          undefined,
        );
        if (!r) continue;
        const dep = pick(r, depth);
        if (dep && !pkg.deps.includes(`${dep.name}@${dep.version}`))
          pkg.deps.push(`${dep.name}@${dep.version}`);
      }
    }
  };
  const rows: string[] = [];
  const memberRows: { name: string; version: string; deps: string[] }[] = [];
  for (const member of members) {
    const pkg = table(member.value?.package)!;
    const deps: string[] = [];
    for (const { values } of dependencyTables(member.value)) {
      for (const [alias, value] of Object.entries(values)) {
        const r = request(
          alias,
          typeof value === "string" ? value : (table(value) ?? {}),
          workspaceDeps,
        );
        const dep = r && pick(r, 0);
        if (dep && !deps.includes(`${dep.name}@${dep.version}`))
          deps.push(`${dep.name}@${dep.version}`);
      }
    }
    const version = string(pkg.version) ?? "0.0.0";
    memberRows.push({ name: string(pkg.name) ?? "", version, deps });
  }
  if (!chosen.size) return null;
  const counts = new Map<string, number>();
  for (const c of chosen.values())
    counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  const descriptor = (key: string) => {
    const at = key.lastIndexOf("@");
    const name = key.slice(0, at);
    return (counts.get(name) ?? 0) > 1 ? `${name} ${key.slice(at + 1)}` : name;
  };
  const list = (deps: string[]) =>
    deps.length
      ? `dependencies = [\n${deps
          .map(descriptor)
          .sort()
          .map((d) => ` ${JSON.stringify(d)},`)
          .join("\n")}\n]\n`
      : "";
  for (const m of memberRows)
    rows.push(
      `[[package]]\nname = ${JSON.stringify(m.name)}\nversion = ${JSON.stringify(m.version)}\n${list(m.deps)}`,
    );
  for (const c of [...chosen.values()].sort((a, b) =>
    a.name === b.name
      ? compareVersions(a.version, b.version)
      : a.name < b.name
        ? -1
        : 1,
  ))
    rows.push(
      `[[package]]\nname = ${JSON.stringify(c.name)}\nversion = ${JSON.stringify(c.version)}\nsource = ${JSON.stringify(CRATES_IO)}\nchecksum = ${JSON.stringify(c.checksum)}\n${list(c.deps)}`,
    );
  return `version = 4\n\n${rows.join("\n")}`;
}

/**
 * Reads of the cache by file identity, so many workspace roots share them;
 * a changed file (another size or time) is read again.
 */
const reads = new Map<string, unknown>();
function readOnce<T>(path: string, read: () => T): T {
  const { size, mtimeMs } = statSync(path);
  const key = `${path}|${size}|${mtimeMs}`;
  if (!reads.has(key)) {
    if (reads.size > 50_000) reads.clear();
    reads.set(key, read());
  }
  return reads.get(key) as T;
}

const checksumOf = (path: string) =>
  readOnce(path, () =>
    createHash("sha256").update(readFileSync(path)).digest("hex"),
  );

/** A cached package's own manifest, when its source is unpacked. */
function sourceManifest(
  home: string,
  index: string,
  name: string,
  version: string,
): TomlTable | undefined {
  try {
    const dir = join(home, "registry", "src", index, `${name}-${version}`);
    statSync(join(dir, ".cargo-ok"));
    const file = join(dir, "Cargo.toml");
    return (
      readOnce(file, () => readToml(readFileSync(file, "utf8"))) ?? undefined
    );
  } catch {
    return undefined;
  }
}

function optionalDeps(manifest: TomlTable): Set<string> {
  const names = new Set<string>();
  for (const { values } of dependencyTables(manifest))
    for (const [alias, value] of Object.entries(values))
      if (table(value)?.optional === true) names.add(alias);
  return names;
}

/** Turns features on, following each feature's own list. */
function enable(pkg: Chosen, requested: readonly string[]) {
  const features = table(pkg.manifest.features) ?? {};
  const queue = [...requested];
  while (queue.length) {
    const f = queue.pop()!;
    if (pkg.features.has(f)) continue;
    pkg.features.add(f);
    for (const next of strings(features[f]) ?? [])
      if (!next.includes("/") && !next.startsWith("dep:")) queue.push(next);
  }
}

/** Optional dependencies the enabled features turn on. */
function activeOptional(pkg: Chosen): Set<string> {
  const features = table(pkg.manifest.features) ?? {};
  const optional = optionalDeps(pkg.manifest);
  const active = new Set<string>();
  for (const f of pkg.features) {
    if (optional.has(f)) active.add(f);
    for (const value of strings(features[f]) ?? []) {
      const dep =
        /^dep:(.+)$/.exec(value)?.[1] ?? /^([^/?]+)\//.exec(value)?.[1];
      if (dep && optional.has(dep)) active.add(dep);
      else if (optional.has(value)) active.add(value);
    }
  }
  return active;
}
