// SPDX-License-Identifier: MIT
/**
 * C-43: the route's key for a snapshot: the route and tool versions, the
 * configuration, the captured Cargo contexts and Rust files, every other
 * project file's listing and the crate cache state.
 */
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import { ANALYZER_CONFIG, type RustInstallation } from "./toolchain-install.js";
import { readCacheFile } from "./toolchain-cache.js";
import type { PreparedRun } from "./toolchain-prepare.js";
import type { OtherFiles } from "./toolchain-reads.js";
import { skipped } from "./toolchain-run-folder.js";

/** Bumped whenever the route's run or its records change: old caches are not read. */
export const ROUTE_VERSION = "c43-25";

/**
 * Every project file the index does not capture, by path, size and
 * modification time: build scripts, `include_str!` and `include!` read them.
 * A changed time only costs a re-run. Those that another language owns are
 * kept apart: a run says which of them count (toolchain-reads.ts).
 */
async function treeListing(
  root: string,
  captured: ReadonlySet<string>,
  owned: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<{ listing: string; others: OtherFiles }> {
  const lines: string[] = [];
  const others = new Map<string, string>();
  const walk = async (dir: string, rel: string) => {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      lines.push(`${rel}/\u0000unreadable`);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped(path, entry.name, rel === "")) await walk(path, relative);
      } else if (!captured.has(relative)) {
        try {
          const info = await stat(path);
          if (owned.has(relative))
            others.set(relative, `${info.size}\u0000${info.mtimeMs}`);
          else
            lines.push(`${relative}\u0000${info.size}\u0000${info.mtimeMs}`);
        } catch {
          lines.push(`${relative}\u0000missing`);
        }
      }
    }
  };
  await walk(root, "");
  return { listing: lines.join("\n"), others };
}

/** Cargo can advance an offline Git dependency to a ref already in its cache. */
async function gitCacheState(root: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  const missing = (error: unknown) =>
    (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
  const entries = async (directory: string) => {
    signal?.throwIfAborted();
    const names = await readdir(directory, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (missing(error)) return [];
        throw error;
      },
    );
    return names.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  };
  const record = (path: string, value: string) => {
    hash.update(relative(root, path)).update("\0").update(value).update("\0");
  };
  const file = async (path: string) => {
    const state = await readCacheFile(path, undefined, false, signal).catch(
      (error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      },
    );
    record(path, state?.hash ?? "absent");
  };
  const walk = async (directory: string) => {
    for (const entry of await entries(directory)) {
      if (entry.name.endsWith(".lock")) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else await file(path);
    }
  };
  for (const entry of await entries(root)) {
    const database = join(root, entry.name);
    record(database, "database");
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    for (const name of [
      "HEAD",
      "FETCH_HEAD",
      "packed-refs",
      "shallow",
      "config",
    ])
      await file(join(database, name));
    await walk(join(database, "refs"));
    await walk(join(database, "reftable"));
  }
  return hash.digest("hex");
}

/** Archive availability and mutable Git references in the crate cache. */
export async function crateCacheState(
  cargoHome: string,
  lockText: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const registries: string[] = [];
  try {
    for (const dir of await readdir(join(cargoHome, "registry", "cache")))
      registries.push(join(cargoHome, "registry", "cache", dir));
  } catch {
    /* no cache */
  }
  const archives = new Set<string>();
  for (const dir of registries) {
    signal?.throwIfAborted();
    try {
      for (const name of await readdir(dir)) archives.add(name);
    } catch {
      /* unreadable */
    }
  }
  const gitDb = await gitCacheState(join(cargoHome, "git", "db"), signal);
  // Without a lock the packages cargo resolves are recorded with the run
  // (ResolvedInputs.registry): the rest of the cache is not an input.
  if (lockText === undefined) return `no Cargo.lock\n${gitDb}`;
  const lines: string[] = [];
  for (const block of lockText.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    const source = /^source = "([^"]+)"/m.exec(block)?.[1];
    if (!name || !version || !source) continue;
    if (source.startsWith("git+")) lines.push(`${name} ${version} git`);
    else
      lines.push(
        `${name} ${version} ${archives.has(`${name}-${version}.crate`) ? 1 : 0}`,
      );
  }
  return `${lines.sort().join("\n")}\n${gitDb}`;
}

/**
 * The route's key for this snapshot: the route and tool versions, the
 * configuration and build target, the Cargo configuration outside the
 * project (hashed), every captured manifest, lockfile and Cargo
 * configuration, every captured Rust file's path and content hash, every
 * other project file's path, size and time but for `owned` ones (another
 * language's), and the crate cache state.
 */
export async function routeKey(
  root: string,
  install: RustInstallation,
  sources: readonly { path: string; hash: string }[],
  contexts: readonly { path: string; text?: string | undefined }[],
  prepared: PreparedRun,
  owned: readonly { path: string }[],
  signal?: AbortSignal,
) {
  const captured = new Set([
    ...sources.map((file) => file.path),
    ...contexts.map((file) => file.path),
  ]);
  const manifest = prepared.manifest;
  const lock = contexts.find((file) => file.path === lockPath(manifest))?.text;
  const crateCache = await crateCacheState(install.cargoHome, lock, signal);
  const { listing, others } = await treeListing(
    root,
    captured,
    new Set(owned.map((file) => file.path)),
    signal,
  );
  const key = hashParts(
    ROUTE_VERSION,
    ...(manifest === undefined ? [] : ["c75-3", manifest]),
    ...(prepared.macroConfigs ? ["c80", prepared.macroConfigs] : []),
    // C-109: absent without declared inputs, so such a key is unchanged.
    ...(prepared.inputs ? ["c109", prepared.inputs.fingerprint] : []),
    install.analyzer,
    install.analyzerVersion,
    install.stamp,
    install.rustcVersion,
    install.identity,
    install.sysroot,
    install.configuration,
    JSON.stringify(ANALYZER_CONFIG),
    install.cargoHome,
    prepared.outside,
    ...[...contexts]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(
        (file) =>
          `${file.path}\u0000${file.text === undefined ? "\u0000absent" : hashParts(file.text)}`,
      ),
    ...[...sources]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((file) => `${file.path}\u0000${file.hash}`),
    listing,
    crateCache,
  );
  return { key, crateCache, others, ...prepared };
}

export const lockPath = (manifest?: string) =>
  manifest === undefined
    ? "Cargo.lock"
    : posix.join(posix.dirname(manifest), "Cargo.lock");
