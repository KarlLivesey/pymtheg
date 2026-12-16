// SPDX-License-Identifier: MIT
// Cargo's offline resolution of a workspace without Cargo.lock, kept between
// index runs. Cargo resolves from its local registry cache alone, so the
// lock it writes depends only on the captured Cargo files, on which cargo
// and rustc run, and on what that cache holds for the packages involved.
// The kept answer is used only when all of those are as they were; any
// change asks Cargo again. Only an answer Cargo gave is kept, never a
// failure. It lives in the user's cache folder (D22), never in the
// checkout, and nothing found in the checkout chooses what runs.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import { threadId } from "node:worker_threads";
import type { ContextFile } from "../../types.js";
import { contentHash } from "../../identity.js";
import { userCacheDirectory } from "../../../project/local-trust.js";
import { dependencyTables, string } from "./cargo-manifest.js";
import type { HostCargo, Written } from "./cargo-run.js";
import { readToml, table } from "./toml.js";

type Context = Pick<ContextFile, "path" | "status" | "text">;

/** Bumped when what is kept, or how it is keyed, changes. */
const FORMAT = "1";

/** The folder of kept resolutions, or undefined (a test without its own cache). */
function folder(): string | undefined {
  if (process.env.PYMTHEG_TEST && !process.env.PYMTHEG_CACHE_HOME)
    return undefined;
  return join(userCacheDirectory(), "rust-derived-locks");
}

/** A file's identity for the key: size and modification time, or absent. */
function stamp(path: string): string {
  try {
    const info = statSync(path);
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return "-";
  }
}

/**
 * A cache file's content, hashed: Cargo rewrites some (a sparse index's
 * `config.json`) unchanged on every online fetch, which a modification
 * time would count as a change. A folder counts by name only.
 */
function contentStamp(path: string): string {
  try {
    return statSync(path).isDirectory()
      ? "folder"
      : contentHash(readFileSync(path, "latin1"));
  } catch {
    return "-";
  }
}

/** A downloaded `.crate` file, which Cargo never changes once written. */
function sizeStamp(path: string): string {
  try {
    return String(statSync(path).size);
  } catch {
    return "-";
  }
}

/** The program and settings a Cargo call runs with (cargo-run.ts runCargo). */
export function cargoIdentity(cargo: HostCargo, home: string) {
  const env = Object.fromEntries(
    Object.entries(cargo.env)
      .filter(([name]) => /^(CARGO|RUSTUP)_|^RUSTC/.test(name))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return {
    cargo: [cargo.path, stamp(cargo.path)],
    rustc: cargo.env.RUSTC ? [cargo.env.RUSTC, stamp(cargo.env.RUSTC)] : null,
    args: cargo.args ?? [],
    noFetch: cargo.noFetch ?? null,
    env,
    home,
  };
}

/** Cargo's index cache file name for a package (`.cache/<prefix>/<name>`). */
function indexPath(name: string): string {
  const lower = name.toLowerCase();
  return lower.length <= 2
    ? `${lower.length}/${lower}`
    : lower.length === 3
      ? `3/${lower[0]}/${lower}`
      : `${lower.slice(0, 2)}/${lower.slice(2, 4)}/${lower}`;
}

/** The package names the manifests depend on, by their registry names. */
function dependencyNames(contexts: readonly Context[]): string[] {
  const names = new Set<string>();
  for (const c of contexts) {
    if (posix.basename(c.path) !== "Cargo.toml" || c.status !== "clean")
      continue;
    const value = readToml(c.text);
    const tables = [
      ...dependencyTables(value),
      { values: table(table(value?.workspace)?.dependencies) ?? {} },
    ];
    for (const { values } of tables)
      for (const [key, entry] of Object.entries(values))
        names.add(string(table(entry)?.package) ?? key);
  }
  return [...names];
}

/** The package names a lock lists. */
function lockNames(text: string): string[] {
  const packages = readToml(text)?.package;
  return Array.isArray(packages)
    ? packages
        .map((entry) => string(table(entry)?.name))
        .filter((name): name is string => name !== undefined)
    : [];
}

/**
 * What the local registry cache holds for `names`: in every registry, the
 * index cache entry of each name and the downloaded `.crate` files of it,
 * and each registry's own top-level files (its configuration).
 */
function registryState(home: string, names: readonly string[]) {
  const list = (dir: string) => {
    try {
      return readdirSync(dir).sort();
    } catch {
      return [];
    }
  };
  const sorted = [...new Set(names)].sort();
  const index = join(home, "registry", "index");
  const cache = join(home, "registry", "cache");
  return {
    index: list(index).map((registry) => [
      registry,
      list(join(index, registry))
        .filter((entry) => entry !== ".cache")
        .map((entry) => [entry, contentStamp(join(index, registry, entry))]),
      sorted.map((name) =>
        contentStamp(join(index, registry, ".cache", indexPath(name))),
      ),
    ]),
    cache: list(cache).map((registry) => {
      // Each file under every name it can belong to: `<name>-<digit>…`.
      const byName = new Map<string, string[]>();
      for (const file of list(join(cache, registry)))
        for (let at = file.indexOf("-"); at > 0; at = file.indexOf("-", at + 1))
          if (/\d/.test(file[at + 1] ?? "")) {
            const name = file.slice(0, at);
            byName.set(name, [...(byName.get(name) ?? []), file]);
          }
      return [
        registry,
        sorted.map((name) =>
          (byName.get(name) ?? []).map((file) => [
            file,
            sizeStamp(join(cache, registry, file)),
          ]),
        ),
      ];
    }),
  };
}

/** `registryState`, hashed: what a kept answer records and compares. */
const registryStamp = (home: string, names: readonly string[]) =>
  contentHash(JSON.stringify(registryState(home, names)));

type Kept = { names: string[]; state: string; written: Written };

/**
 * `resolve` (Cargo's offline resolution of `root`), or the answer it gave
 * before for the same Cargo files, Cargo and registry cache state.
 * Without a resolver, only read the cache and return null on a miss.
 */
export async function keptOfflineLock(
  root: string,
  contexts: readonly Context[],
  home: string,
  cargo: HostCargo,
  resolve?: () => Promise<Written | null>,
): Promise<Written | null> {
  const place = folder();
  if (!place) return resolve ? resolve() : null;
  const files = contexts
    .map((c) => [c.path, c.status, c.text])
    .sort(([a], [b]) => ((a as string) < (b as string) ? -1 : 1));
  const key = contentHash(
    JSON.stringify([FORMAT, root, files, cargoIdentity(cargo, home)]),
  );
  const path = join(place, key);
  const state = (names: readonly string[]) => registryStamp(home, names);
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as Kept;
    if (kept.state === state(kept.names)) return kept.written;
  } catch {
    // Not kept yet, unreadable or stale.
  }
  if (!resolve) return null;
  const names = dependencyNames(contexts);
  const before = state(names);
  const written = await resolve();
  // A failure is never kept, nor an answer while the cache was changing.
  if (!written || state(names) !== before) return written;
  const all = [...names, ...("lock" in written ? lockNames(written.lock) : [])];
  try {
    mkdirSync(place, { recursive: true, mode: 0o700 });
    // Written aside and renamed, so a reader never sees a partial file.
    const temporary = `${path}.${process.pid}.${threadId}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({ names: all, state: state(all), written } satisfies Kept),
    );
    renameSync(temporary, path);
  } catch {
    // The cache is optional: Cargo's answer stands either way.
  }
  return written;
}

/** What `withDerivedLocks` gave, and the registry cache state it read. */
type KeptDerived = { names: string[]; state: string; contexts: Context[] };

/**
 * The Cargo contexts a run derived (locks Cargo wrote or brought up to date,
 * after fetching what the cache lacked) for exactly these Cargo files
 * (manifests, committed locks, configuration) and this Cargo: the
 * resolution a sync reuses, since an edit to a source file cannot change
 * the dependency graph. It is reused only while the registry cache holds
 * the same for every package the manifests and derived locks name, as
 * `keptOfflineLock` checks. Only a run that asked Cargo, reported no
 * problem, and during which the cache did not change, is kept: a workspace
 * Cargo had nothing to resolve for leaves nothing in the user's cache.
 */
export function keptDerived(
  contexts: readonly Context[],
  home: string,
  cargo: HostCargo,
): {
  read: () => Context[] | undefined;
  keep: <
    T extends {
      contexts: Context[];
      notices: readonly unknown[];
      asked: boolean;
    },
  >(
    derive: () => Promise<T>,
  ) => Promise<T>;
} {
  const place = folder();
  const files = contexts
    .map((c) => [c.path, c.status, c.text])
    .sort(([a], [b]) => ((a as string) < (b as string) ? -1 : 1));
  const path =
    place &&
    join(
      place,
      `derived-${contentHash(JSON.stringify([FORMAT, files, cargoIdentity(cargo, home)]))}`,
    );
  return {
    read: () => {
      if (!path) return undefined;
      try {
        const kept = JSON.parse(readFileSync(path, "utf8")) as KeptDerived;
        return kept.state === registryStamp(home, kept.names)
          ? kept.contexts
          : undefined;
      } catch {
        return undefined;
      }
    },
    keep: async (derive) => {
      if (!place || !path) return derive();
      const names = dependencyNames(contexts);
      const before = registryStamp(home, names);
      const result = await derive();
      // Kept only when Cargo resolved or fetched without a problem, and the
      // cache did not change meanwhile.
      if (
        !result.asked ||
        result.notices.length ||
        registryStamp(home, names) !== before
      )
        return result;
      const all = [
        ...names,
        ...result.contexts.flatMap((c) =>
          posix.basename(c.path) === "Cargo.lock" && c.status === "clean"
            ? lockNames(c.text)
            : [],
        ),
      ];
      try {
        mkdirSync(place, { recursive: true, mode: 0o700 });
        const temporary = `${path}.${process.pid}.${threadId}.tmp`;
        writeFileSync(
          temporary,
          JSON.stringify({
            names: all,
            state: registryStamp(home, all),
            contexts: result.contexts,
          } satisfies KeptDerived),
        );
        renameSync(temporary, path);
      } catch {
        // The cache is optional: the derived contexts stand either way.
      }
      return result;
    },
  };
}
