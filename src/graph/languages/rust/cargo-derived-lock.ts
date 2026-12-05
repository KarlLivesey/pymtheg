// SPDX-License-Identifier: MIT
// A workspace without Cargo.lock (most libraries do not commit one): its
// dependency versions are worked out the way Cargo would, offline, from the
// local registry cache, and the result is used exactly as a committed lock.
// Cargo's own resolver runs (`cargo generate-lockfile --offline`) on a copy
// of the manifests outside the checkout, but only on the trusted toolchain
// route, which may run the project's tools; otherwise, and when Cargo cannot
// resolve offline, each dependency takes the highest cached version that
// meets its requirement and features, which is Cargo's offline choice from
// the same cache. Nothing is fetched and the checkout is
// never touched. A derived lock is keyed by the manifests and the cache's
// contents, so either changing derives it again.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { userCacheDirectory } from "../../../project/local-trust.js";
import type { ContextFile } from "../../types.js";
import { configOverrides } from "./cargo-lock.js";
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

/** The table a derived lock carries, so its version source can say so. */
export const DERIVED_TABLE = "pymtheg";
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";
const memo = new Map<string, string | null>();

/** Whether a lock document was derived from the local cache. */
export const derivedLock = (lock: TomlTable | null | undefined) =>
  string(table(lock?.[DERIVED_TABLE])?.derived) === "local-cache";

/** Workspace root manifests that have no captured Cargo.lock beside them. */
export function unlockedRoots(contexts: readonly Context[]): string[] {
  const docs: ManifestDoc[] = contexts
    .filter((c) => posix.basename(c.path) === "Cargo.toml")
    .map((c) => ({
      path: c.path,
      dir: posix.dirname(c.path),
      value: c.status === "clean" ? readToml(c.text) : null,
    }));
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const locks = new Set(
    contexts
      .filter((c) => posix.basename(c.path) === "Cargo.lock")
      .map((c) => c.path),
  );
  const roots = new Set<string>();
  for (const doc of docs) {
    if (!table(doc.value?.package)) continue;
    const ws = workspaceFor(doc, docs, byPath);
    if (ws.doc && !ws.known) continue;
    roots.add(ws.doc?.path ?? doc.path);
  }
  return [...roots]
    .filter((root) => !locks.has(posix.join(posix.dirname(root), "Cargo.lock")))
    .sort();
}

/**
 * The contexts with a derived Cargo.lock beside every workspace root that
 * has none. A Cargo config that replaces sources or patches crates leaves
 * them underived, as it leaves a committed lock's registry sources open.
 */
export async function withDerivedLocks(
  contexts: readonly Context[],
  home: string,
  /** A verified cargo of the trusted toolchain route, and its environment. */
  cargo?: { path: string; env: Readonly<Record<string, string | undefined>> },
): Promise<Context[]> {
  const roots = unlockedRoots(contexts);
  const overrides = configOverrides(contexts);
  if (!roots.length || overrides.open || overrides.names.size)
    return [...contexts];
  const listing = cacheListing(home);
  const manifests = contexts
    .filter((c) => posix.basename(c.path) === "Cargo.toml")
    .map((c) => [c.path, c.status === "clean" ? c.text : null] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const derive = async (root: string): Promise<Context | undefined> => {
    const key = createHash("sha256")
      .update(JSON.stringify([root, manifests, listing.signature]))
      .digest("hex");
    let text = memo.get(key);
    if (text === undefined) {
      text = await cached(key, async () => {
        const fromCargo = cargo
          ? await cargoLock(root, manifests, home, cargo)
          : null;
        return fromCargo ?? fallbackLock(root, contexts, home, listing);
      });
      memo.set(key, text);
    }
    return text
      ? {
          path: posix.join(posix.dirname(root), "Cargo.lock"),
          status: "clean",
          text: `${text.trimEnd()}\n\n[${DERIVED_TABLE}]\nderived = "local-cache"\n`,
        }
      : undefined;
  };
  // A few roots at a time: each runs its own resolver.
  const derived: Context[] = [];
  for (let i = 0; i < roots.length; i += 4)
    for (const lock of await Promise.all(roots.slice(i, i + 4).map(derive)))
      if (lock) derived.push(lock);
  return [...contexts, ...derived];
}

/** Derived locks in the user's cache folder, outside the checkout, by key. */
async function cached(
  key: string,
  derive: () => Promise<string | null>,
): Promise<string | null> {
  const folder = join(userCacheDirectory(), "rust-derived-locks");
  const file = join(folder, `${key}.lock`);
  try {
    // An empty file records that nothing could be derived.
    return (await readFile(file, "utf8")) || null;
  } catch {
    // Not derived yet.
  }
  const text = await derive();
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(file, text ?? "");
  } catch {
    // A cache that cannot be written only costs another derivation.
  }
  return text;
}

/** Cargo's own resolver, offline, on a copy of the manifests. */
async function cargoLock(
  root: string,
  manifests: readonly (readonly [string, string | null])[],
  home: string,
  cargo: { path: string; env: Readonly<Record<string, string | undefined>> },
): Promise<string | null> {
  if (manifests.some(([, text]) => text === null)) return null;
  const dir = await mkdtemp(join(tmpdir(), "pymtheg-lock-"));
  try {
    for (const [path, text] of manifests) {
      await mkdir(join(dir, posix.dirname(path)), { recursive: true });
      await writeFile(join(dir, path), text!);
      // Cargo wants a target per package; target files do not change what
      // resolves, so each one the manifest can name is left empty.
      const value = readToml(text!);
      if (!table(value?.package)) continue;
      const targets = ["src/lib.rs", "src/main.rs"];
      for (const key of ["lib", "bin", "example", "test", "bench"]) {
        const entry = value?.[key];
        for (const t of Array.isArray(entry) ? entry : [entry]) {
          const target = string(table(t)?.path);
          if (target) targets.push(target);
        }
      }
      const build = string(table(value?.package)?.build);
      if (build) targets.push(build);
      for (const target of targets) {
        const at = join(dir, posix.dirname(path), target);
        if (!at.startsWith(dir)) continue;
        await mkdir(join(at, ".."), { recursive: true });
        await writeFile(at, "", { flag: "a" });
      }
    }
    const ok = await new Promise<boolean>((resolve) =>
      execFile(
        cargo.path,
        ["generate-lockfile", "--offline", "--manifest-path", join(dir, root)],
        {
          cwd: join(dir, posix.dirname(root)),
          env: { ...cargo.env, CARGO_HOME: home, CARGO_NET_OFFLINE: "true" },
          timeout: 300_000,
          maxBuffer: 16 * 1024 * 1024,
        },
        (error) => resolve(!error),
      ),
    );
    if (!ok) return null;
    return await readFile(join(dir, posix.dirname(root), "Cargo.lock"), "utf8");
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type Listing = {
  /** Package name -> versions with a cached archive, highest first. */
  versions: Map<string, string[]>;
  /** Archive path by `name@version`. */
  archives: Map<string, { cache: string; index: string }>;
  signature: string;
};

/** The registry cache's archives, read once per call. */
function cacheListing(home: string): Listing {
  const versions = new Map<string, string[]>();
  const archives = new Map<string, { cache: string; index: string }>();
  const names: string[] = [];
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
      names.push(`${index}/${file}`);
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
  return {
    versions,
    archives,
    signature: createHash("sha256")
      .update(names.sort().join("\n"))
      .digest("hex"),
  };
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
function request(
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

/**
 * Cargo's offline choice without Cargo: each requirement takes the highest
 * cached version that meets it and offers its features, and each chosen
 * package's own normal and build dependencies follow, with the optional
 * ones its enabled features turn on.
 */
function fallbackLock(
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
          checksum: createHash("sha256")
            .update(readFileSync(archive.cache))
            .digest("hex"),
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
    return readToml(readFileSync(join(dir, "Cargo.toml"), "utf8")) ?? undefined;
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
