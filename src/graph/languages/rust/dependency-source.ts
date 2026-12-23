// SPDX-License-Identifier: MIT
// Dependency source as an index input. A registry package that Cargo.lock pins by version and checksum
// has fixed source. It is read from Cargo's registry checkout under
// CARGO_HOME, and only when the cached archive there has that checksum, so the
// text is the lock entry's and never changes for it. A package whose source
// is not present (cargo-derived-lock.ts fetches it when it can) answers
// nothing. Files are read and parsed when a lookup first needs them, once
// per phase.
import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import type { ContextFile } from "../../types.js";
import type { DependencyMacro, ModuleFacts } from "./dependency-facts.js";
import { keptFileFacts, type KeptFactsPlace } from "./dependency-cache.js";
import { readToml, table, type TomlTable } from "./toml.js";
import { lockSource } from "./cargo-sources.js";
import { lockKey } from "./cargo-lock.js";

type Contexts = readonly Pick<ContextFile, "path" | "status" | "text">[];

/** The index's locked registry packages: plain data, read from lockfiles. */
export type DependencySources = {
  home: string;
  /** Scoped lock key (`scopedKey`) -> checksum. */
  checksums: Record<string, string>;
  /** Scoped lock key -> dependency package name -> scoped key, when unique. */
  links: Record<string, Map<string, string>>;
  /** Lock keys with a dependency whose locked package is not unique. */
  partial?: Record<string, true>;
  /** Where parsed dependency facts are kept between runs (dependency-cache.ts). */
  factsFolder?: string;
  /**
   * Standard macros the installed toolchain shows cannot bind a name where
   * they are invoked (std-macro-facts.ts); absent without its facts.
   */
  standardMacros?: string[];
};
/** One package's source as read so far. */
export type CrateSource = {
  key: string;
  directory: string;
  procMacro: boolean;
  edition: string;
  /** The library root file, crate-relative. */
  root: string;
  /** Extern name used in the source -> lock key. */
  externs: Map<string, string>;
  /** Modules read so far; `null` when a module could not be read. */
  modules: Map<string, ModuleFacts | null>;
  /** Out-of-line modules declared by the files read so far. */
  declared: Map<string, { candidates: string[]; modRs: boolean }>;
  /** `#[macro_export]` names, or null when they cannot all be read. */
  macroExports?: string[] | null;
  /** Their definitions by name, read with them. */
  macroProfiles?: Map<string, DependencyMacro[]>;
  /** Where this crate's parsed file facts are kept, when they are. */
  kept?: KeptFactsPlace;
  /** Its reader's record of what was read. */
  reads: DependencyReads;
};
/** A phase's reading state over the index's dependency sources. */
export type DependencyReader = {
  sources: DependencySources;
  crates: Map<string, CrateSource | null>;
  /** What it read outside the checkout (`DependencyReads`). */
  reads: DependencyReads;
};
/**
 * What a reader read outside the checkout, by absolute path: each file's
 * and archive's identity before it was read (`fileIdentity`), or a listed
 * directory's entries (`listingIdentity`). A later sync that finds every
 * one the same knows a run would read the same (`readsHold`).
 */
export type DependencyReads = Map<string, string>;

/**
 * A file's identity: device, inode, size and nanosecond mtime and ctime
 * (an in-place rewrite with its mtime put back still moves ctime), of the
 * path itself and of what it leads to, which the reader reads (a link
 * pointed elsewhere, or its target changed, both count); "-" for either
 * that cannot be stated.
 */
export function fileIdentity(path: string): string {
  const identity = (follow: boolean) => {
    try {
      const s = (follow ? statSync : lstatSync)(path, { bigint: true });
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    } catch {
      return "-";
    }
  };
  return `${identity(false)}|${identity(true)}`;
}
/** A directory's entries, each name with its kind; "-" when unreadable. */
export function listingIdentity(path: string): string {
  try {
    return `list:${readdirSync(path, { withFileTypes: true })
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .sort()
      .join("\0")}`;
  } catch {
    return "-";
  }
}
/** Whether every recorded read would read the same now. */
export function readsHold(reads: Iterable<readonly [string, string]>): boolean {
  for (const [path, identity] of reads)
    if (
      (identity.startsWith("list:")
        ? listingIdentity(path)
        : fileIdentity(path)) !== identity
    )
      return false;
  return true;
}

const MAX_FILE = 4 * 1024 * 1024;
const MAX_SCAN = 4000;

export function cargoHome(env: NodeJS.ProcessEnv): string {
  return env.CARGO_HOME || join(env.HOME || homedir(), ".cargo");
}

/**
 * Where a run looks for dependency sources outside the checkout: the Cargo
 * home as named and as resolved through links, and the environment Cargo
 * and rustup read. What a run read (DependencyReads) describes the
 * dependencies only where these are the same.
 */
export function sourcesPlace(env: NodeJS.ProcessEnv): string {
  const home = cargoHome(env);
  let resolved: string | null;
  try {
    resolved = realpathSync(home);
  } catch {
    resolved = null;
  }
  const read = Object.entries(env)
    .filter(([name]) => /^(CARGO|RUSTUP)_|^RUSTC|^HOME$/.test(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256")
    .update(JSON.stringify([home, resolved, read]))
    .digest("hex");
}

type LockRow = TomlTable & { name: string; version: string };

/**
 * A lock entry as one lockfile resolves it. Cargo resolves each workspace
 * through its own lock, so the entry's dependencies are that lockfile's:
 * the same `name@version` in two lockfiles may depend on different versions.
 */
export const scopedKey = (lockPath: string, key: string) =>
  `${key}\n${lockPath}`;
/** The lock entry (`name@version`) of a scoped key. */
const lockEntry = (scoped: string) => scoped.slice(0, scoped.indexOf("\n"));

/** The locked registry packages of every captured lockfile, per lockfile. */
export function dependencySources(
  contexts: Contexts,
  home: string,
): DependencySources {
  const checksums = new Map<string, string | null>();
  const links = new Map<string, Map<string, string | null>>();
  for (const context of contexts) {
    if (posix.basename(context.path) !== "Cargo.lock") continue;
    const lock = context.status === "clean" ? readToml(context.text) : null;
    const rows = (Array.isArray(lock?.package) ? lock.package : [])
      .map((row) => table(row))
      .filter(
        (row): row is LockRow =>
          typeof row?.name === "string" && typeof row.version === "string",
      );
    const versions = new Map<string, string[]>();
    for (const row of rows)
      versions.set(row.name, [...(versions.get(row.name) ?? []), row.version]);
    for (const row of rows) {
      const key = scopedKey(context.path, lockKey(row.name, row.version));
      const identity = lockSource(row.source);
      if (
        typeof row.checksum !== "string" ||
        !(identity === "crates-io" || identity?.startsWith("registry:"))
      )
        continue;
      const previous = checksums.get(key);
      checksums.set(
        key,
        previous === undefined || previous === row.checksum
          ? row.checksum
          : null,
      );
      // Each dependency descriptor names one locked package.
      const edges = links.get(key) ?? new Map<string, string | null>();
      links.set(key, edges);
      for (const descriptor of Array.isArray(row.dependencies)
        ? row.dependencies
        : []) {
        if (typeof descriptor !== "string") continue;
        const [name, version] = descriptor.split(" ");
        const candidates = version ? [version] : (versions.get(name!) ?? []);
        const target =
          candidates.length === 1
            ? scopedKey(context.path, lockKey(name!, candidates[0]!))
            : null;
        const known = edges.get(name!);
        edges.set(
          name!,
          known === undefined || known === target ? target : null,
        );
      }
    }
  }
  const sources: DependencySources = { home, checksums: {}, links: {} };
  for (const [key, checksum] of checksums)
    if (checksum) {
      sources.checksums[key] = checksum;
      if ([...(links.get(key) ?? [])].some((edge) => edge[1] === null))
        (sources.partial ??= {})[key] = true;
      sources.links[key] = new Map(
        [...(links.get(key) ?? [])].filter(
          (edge): edge is [string, string] => edge[1] !== null,
        ),
      );
    }
  return sources;
}

export const openDependencySources = (
  sources: DependencySources,
): DependencyReader => ({ sources, crates: new Map(), reads: new Map() });

/**
 * The registry checkout extracted from the archive with this checksum (with
 * `verify` off, from an archive of the package's name and version).
 */
function registryDirectory(
  home: string,
  key: string,
  checksum: string,
  reads: DependencyReads,
) {
  const cache = join(home, "registry", "cache");
  reads.set(cache, listingIdentity(cache));
  const indexes = registryIndexes(home);
  return (
    indexes && registryDirectoryIn(home, indexes, key, checksum, true, reads)
  );
}

/** The registries Cargo's cache holds archives of, or undefined. */
function registryIndexes(home: string): string[] | undefined {
  try {
    return readdirSync(join(home, "registry", "cache")).sort();
  } catch {
    return undefined;
  }
}

function registryDirectoryIn(
  home: string,
  indexes: readonly string[],
  key: string,
  checksum: string,
  verify: boolean,
  reads?: DependencyReads,
) {
  const at = key.lastIndexOf("@");
  const file = `${key.slice(0, at)}-${key.slice(at + 1)}`;
  for (const index of indexes) {
    try {
      const archive = join(home, "registry", "cache", index, `${file}.crate`);
      reads?.set(archive, fileIdentity(archive));
      if (!verify) statSync(archive);
      else if (
        createHash("sha256").update(readFileSync(archive)).digest("hex") !==
        checksum
      )
        continue;
      const directory = join(home, "registry", "src", index, file);
      const ok = join(directory, ".cargo-ok");
      reads?.set(ok, fileIdentity(ok));
      statSync(ok);
      return directory;
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * How many locked registry packages have no source under `home` (and their
 * names), which
 * `cargo fetch` would make available. With `verify` off an archive's
 * presence counts, unhashed (cheap enough for every index run).
 */
export function missingDependencySources(
  contexts: Contexts,
  home: string,
  verify = true,
): { locked: number; missing: number; names: string[] } {
  const { locked, absent } = absentSources(
    dependencySources(contexts, home),
    verify,
  );
  return {
    locked,
    missing: absent.length,
    names: [
      ...new Set(absent.map((key) => key.slice(0, key.lastIndexOf("@")))),
    ].sort(),
  };
}

/** The locked packages (`name@version`) whose source is not in the cache. */
export function absentSources(
  sources: DependencySources,
  verify = true,
): { locked: number; absent: string[] } {
  const { checksums, home } = sources;
  // A package pinned by several lockfiles is one package.
  const entries = [
    ...new Map(
      Object.entries(checksums).map(([key, checksum]) => [
        `${lockEntry(key)} ${checksum}`,
        [lockEntry(key), checksum] as const,
      ]),
    ).values(),
  ];
  const indexes = registryIndexes(home) ?? [];
  const absent = entries
    .filter(
      ([key, checksum]) =>
        !registryDirectoryIn(home, indexes, key, checksum, verify),
    )
    .map(([key]) => key)
    .sort();
  return { locked: entries.length, absent };
}

/** An ordinary file's text, within the size read; its identity is noted. */
export function readText(
  directory: string,
  path: string,
  reads: DependencyReads,
): string | undefined {
  try {
    const absolute = join(directory, path);
    reads.set(absolute, fileIdentity(absolute));
    const stat = statSync(absolute);
    if (!stat.isFile() || stat.size > MAX_FILE) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      readFileSync(absolute),
    );
  } catch {
    return undefined;
  }
}

/** Dependency tables that apply to the library: normal, any target. */
function normalDependencies(manifest: TomlTable): [string, TomlTable][] {
  const tables = [table(manifest.dependencies)];
  for (const target of Object.values(table(manifest.target) ?? {}))
    tables.push(table(table(target)?.dependencies));
  return tables.flatMap((t) =>
    Object.entries(t ?? {}).map(
      ([alias, value]) => [alias, table(value) ?? {}] as [string, TomlTable],
    ),
  );
}

/** The package's source, when its lock entry's archive is present. */
export function crateSource(
  reader: DependencyReader,
  key: string,
): CrateSource | undefined {
  const cached = reader.crates.get(key);
  if (cached !== undefined) return cached ?? undefined;
  reader.crates.set(key, null);
  const checksum = Object.hasOwn(reader.sources.checksums, key)
    ? reader.sources.checksums[key]
    : undefined;
  const directory =
    checksum &&
    registryDirectory(
      reader.sources.home,
      lockEntry(key),
      checksum,
      reader.reads,
    );
  const text = directory
    ? readText(directory, "Cargo.toml", reader.reads)
    : undefined;
  const manifest = text ? readToml(text) : null;
  if (!directory || !manifest) return undefined;
  const lib = table(manifest.lib);
  const pkg = table(manifest.package);
  const links = Object.hasOwn(reader.sources.links, key)
    ? reader.sources.links[key]!
    : new Map<string, string>();
  const externs = new Map<string, string>();
  for (const [alias, value] of normalDependencies(manifest)) {
    const packageName =
      typeof value.package === "string" ? value.package : alias;
    const target = links.get(packageName);
    if (target) externs.set(alias.replace(/-/g, "_"), target);
  }
  const crate: CrateSource = {
    key,
    directory,
    procMacro: lib?.["proc-macro"] === true || lib?.proc_macro === true,
    edition: typeof pkg?.edition === "string" ? pkg.edition : "2015",
    root: posix.normalize(
      typeof lib?.path === "string" ? lib.path : "src/lib.rs",
    ),
    externs,
    modules: new Map(),
    declared: new Map(),
    reads: reader.reads,
    ...(reader.sources.factsFolder && checksum
      ? { kept: { folder: reader.sources.factsFolder, checksum } }
      : {}),
  };
  reader.crates.set(key, crate);
  return crate;
}

function readModuleFile(
  crate: CrateSource,
  module: string,
  candidates: readonly string[],
  modRs: boolean,
): void {
  const texts = candidates
    .map((path) => posix.normalize(path))
    .map(
      (path) => [path, readText(crate.directory, path, crate.reads)] as const,
    )
    .filter((entry): entry is readonly [string, string] => !!entry[1]);
  if (texts.length !== 1) {
    crate.modules.set(module, null);
    return;
  }
  const [path, text] = texts[0]!;
  const fileDir = posix.dirname(path) === "." ? "" : `${posix.dirname(path)}/`;
  const stem = posix.basename(path, ".rs");
  const read = keptFileFacts(
    crate.kept,
    text,
    module,
    fileDir,
    modRs || stem === "mod" || path === crate.root
      ? fileDir
      : `${fileDir}${stem}/`,
    crate.procMacro,
  );
  for (const [name, found] of read.modules) {
    if (read.failed) {
      found.open = true;
      found.failed = true;
    }
    crate.modules.set(name, found);
  }
  for (const declared of read.files)
    crate.declared.set(declared.module, declared);
}

/** One module's facts, reading its file and its parents' when needed. */
export function crateModule(
  crate: CrateSource,
  module: string,
): ModuleFacts | undefined {
  if (!crate.modules.has(module)) {
    if (!module) readModuleFile(crate, "", [crate.root], true);
    else {
      const parent = module.includes("::")
        ? module.slice(0, module.lastIndexOf("::"))
        : "";
      crateModule(crate, parent);
      const declared = crate.declared.get(module);
      if (declared && !crate.modules.has(module))
        readModuleFile(crate, module, declared.candidates, declared.modRs);
    }
  }
  return crate.modules.get(module) ?? undefined;
}

/**
 * The crate's `#[macro_export]` macros. Only files that mention
 * `macro_export` or `include!` are parsed; a mention inside a macro body, an
 * item-level `include!` or a `#[path]` leaving the library directory leaves
 * them unknown. A proc-macro crate exports none.
 */
export function crateMacroExports(crate: CrateSource): string[] | undefined {
  if (crate.macroExports !== undefined) return crate.macroExports ?? undefined;
  crate.macroExports = crate.procMacro ? [] : null;
  if (crate.procMacro) return [];
  const files: string[] = [];
  const walk = (dir: string): boolean => {
    let entries;
    const absolute = join(crate.directory, dir);
    crate.reads.set(absolute, listingIdentity(absolute));
    try {
      entries = readdirSync(absolute, {
        withFileTypes: true,
      });
    } catch {
      return false;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!walk(path)) return false;
      } else if (entry.name.endsWith(".rs")) files.push(path);
      if (files.length > MAX_SCAN) return false;
    }
    return true;
  };
  if (!walk(posix.dirname(crate.root))) return undefined;
  const names = new Set<string>();
  const profiles = new Map<string, DependencyMacro[]>();
  for (const path of files) {
    const text = readText(crate.directory, path, crate.reads);
    if (text === undefined || /#\s*\[\s*path\s*=\s*"[^"]*\.\./.test(text))
      return undefined;
    if (!/\bmacro_export\b|\binclude\s*!/.test(text)) continue;
    const read = keptFileFacts(crate.kept, text, "", "", "", false);
    if (read.unreadMacros) return undefined;
    for (const name of read.macroExports) names.add(name);
    for (const [name, profile] of read.macroProfiles)
      profiles.set(name, [...(profiles.get(name) ?? []), profile]);
  }
  crate.macroProfiles = profiles;
  crate.macroExports = [...names].sort();
  return crate.macroExports;
}
