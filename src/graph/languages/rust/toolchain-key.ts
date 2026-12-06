// SPDX-License-Identifier: MIT
/**
 * C-43: the route's key for a snapshot: the route and tool versions, the
 * configuration, the captured Cargo contexts and Rust files, every other
 * project file's listing, the crate cache state and the verified standard
 * library impls.
 */
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import {
  ANALYZER_CONFIG,
  type RustInstallation,
  type RustProbe,
} from "./toolchain-install.js";
import { readCacheFile } from "./toolchain-cache.js";
import type { PreparedRun } from "./toolchain-prepare.js";
import { skipped } from "./toolchain-run-folder.js";

/** Bumped whenever the route's run or its records change: old caches are not read. */
export const ROUTE_VERSION = "c43-15";
const standardImplToolchains = [
  {
    compiler: "48a229ceaefd4985c50990b14116b6d856af0985",
    analyzer: "rust-analyzer 1.98.1 (48a229c 2026-09-01)",
    hashes: {
      core: "95242eb094be9ab087c2bd9673736ff2125abb3430835e6a687d4aecf21625eb",
      alloc: "e3289c812f163ba94b10d43f7fa5ba3bf9133adeaaa7733c4d796380e9aeac1e",
    },
  },
  {
    compiler: "b940084d7eb6a299eb4bfeb8e34901bc051e7ac4",
    analyzer: "rust-analyzer 1.99.0 (b940084 2026-09-28)",
    hashes: {
      core: "e3e2314f58cede71077d46befcab3a381f2082130e0672b1bf01f79b5199347c",
      alloc: "3e9e19850a540af6378741210bdf62ef06946b1d0ba6ab34b1bb68330505bb72",
    },
  },
] as const;

// These SCIP descriptors name impl bodies in the verified sysroot sources.
// Other bare trait-impl owners still have no proof: a nominal owner and a
// blanket parameter can have the same spelling in a SCIP descriptor.
const standardImplSources = [
  {
    file: "core/src/convert/mod.rs",
    crate: "core",
    methods: [
      ["convert/impl#[T][`Into<U>`]into().", "convert::<T as Into<U>>::into"],
    ],
  },
  {
    file: "alloc/src/string.rs",
    crate: "alloc",
    methods: [
      [
        "string/impl#[T][ToString]to_string().",
        "string::<T as ToString>::to_string",
      ],
      [
        "string/impl#[String][Clone]clone().",
        "<string::String as Clone>::clone",
      ],
    ],
  },
] as const;

export async function verifiedStandardImpls(
  install: Pick<RustProbe, "sysroot" | "identity" | "analyzerVersion">,
  signal?: AbortSignal,
) {
  const methods = new Map<string, string>();
  const stamps: string[] = [];
  const commit = /^commit-hash: ([a-f0-9]{40})$/m.exec(install.identity)?.[1];
  const toolchain = standardImplToolchains.find(
    ({ compiler, analyzer }) =>
      compiler === commit && analyzer === install.analyzerVersion,
  );
  if (!toolchain) return { methods, stamp: "" };
  // Watch the verified inputs across the analyzer run as well as the read.
  const fileStamp = async (path: string) => {
    const { dev, ino, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
    return [dev, ino, mtimeNs, ctimeNs].join(":");
  };
  for (const source of standardImplSources) {
    const path = join(
      install.sysroot,
      "lib/rustlib/src/rust/library",
      source.file,
    );
    try {
      const before = await fileStamp(path);
      const { hash } = await readCacheFile(path, 1024 * 1024, false, signal);
      if (
        hash !== toolchain.hashes[source.crate] ||
        before !== (await fileStamp(path))
      )
        continue;
      stamps.push(`${source.file}:${before}`);
    } catch {
      signal?.throwIfAborted();
      continue;
    }
    for (const [descriptor, target] of source.methods)
      methods.set(
        `rust-analyzer cargo ${source.crate} https://github.com/rust-lang/rust/library/${source.crate} ${descriptor}`,
        target,
      );
  }
  return { methods, stamp: stamps.join("\n") };
}

/**
 * Every project file the index does not capture, by path, size and
 * modification time: build scripts, `include_str!` and `include!` read them.
 * A changed time only costs a re-run.
 */
async function treeListing(
  root: string,
  captured: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<string> {
  const lines: string[] = [];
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
          lines.push(`${relative}\u0000${info.size}\u0000${info.mtimeMs}`);
        } catch {
          lines.push(`${relative}\u0000missing`);
        }
      }
    }
  };
  await walk(root, "");
  return lines.join("\n");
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
 * other project file's path, size and time, and the crate cache state.
 */
export async function routeKey(
  root: string,
  install: RustInstallation,
  sources: readonly { path: string; hash: string }[],
  contexts: readonly { path: string; text?: string | undefined }[],
  prepared: PreparedRun,
  signal?: AbortSignal,
) {
  const captured = new Set([
    ...sources.map((file) => file.path),
    ...contexts.map((file) => file.path),
  ]);
  const manifest = prepared.manifest;
  const lock = contexts.find((file) => file.path === lockPath(manifest))?.text;
  const crateCache = await crateCacheState(install.cargoHome, lock, signal);
  const standardImpls = await verifiedStandardImpls(install, signal);
  const key = hashParts(
    ROUTE_VERSION,
    ...(manifest === undefined ? [] : ["c75-3", manifest]),
    ...(prepared.macroConfigs ? ["c80", prepared.macroConfigs] : []),
    // C-109: absent without declared inputs, so such a key is unchanged.
    ...(prepared.inputs ? ["c109", prepared.inputs.fingerprint] : []),
    ...(standardImpls.methods.size
      ? [
          "standard-impls",
          standardImpls.stamp,
          JSON.stringify([...standardImpls.methods]),
        ]
      : []),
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
    await treeListing(root, captured, signal),
    crateCache,
  );
  return { key, crateCache, ...prepared, standardImpls };
}

export const lockPath = (manifest?: string) =>
  manifest === undefined
    ? "Cargo.lock"
    : posix.join(posix.dirname(manifest), "Cargo.lock");
