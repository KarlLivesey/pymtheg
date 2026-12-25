// SPDX-License-Identifier: MIT
// The Cargo dependencies an index reads, made available the way Cargo would.
// A locked workspace whose packages are missing from the local cache has
// them fetched (`cargo fetch --locked`). A workspace without Cargo.lock (most
// libraries do not commit one) gets its versions from Cargo's resolver
// offline, then the packages that lock names but the cache lacks are
// fetched as for a committed lock; when the cache cannot satisfy the
// resolver, `cargo fetch` resolves and downloads. All of it runs on a copy of the manifests outside
// the checkout (cargo-run.ts); Cargo's own offline setting applies. When
// Cargo is missing (or found inside the checkout) or cannot resolve, no
// versions are chosen: the dependencies are not read and links into them
// stay unresolved. A missing Cargo or a fetch that fails is reported and the
// index goes on with what is locked and cached. An explicit index asks
// everything afresh, except an offline resolution Cargo gave before for the
// same Cargo files, Cargo and registry cache state (cargo-lock-cache.ts); a
// sync uses what a run without problems derived for the same Cargo files
// and Cargo, since a source edit cannot change the dependency graph. The
// checkout is never written.
import { posix } from "node:path";
import type { ContextFile } from "../../types.js";
import { configOverrides } from "./cargo-lock.js";
import {
  dependencyTables,
  type ManifestDoc,
  string,
  workspaceFor,
} from "./cargo-manifest.js";
import {
  fetchDependencies,
  type HostCargo,
  type RefusedCargo,
  manifestCopy,
  type ManifestCopy,
  offlineLock,
  removeManifestCopy,
} from "./cargo-run.js";
import { keptDerived, keptOfflineLock } from "./cargo-lock-cache.js";
import { missingDependencySources } from "./dependency-source.js";
import { readToml, table, type TomlTable } from "./toml.js";

type Context = Pick<ContextFile, "path" | "status" | "text">;

/** The table a derived lock carries, so its version source can say so. */
export const DERIVED_TABLE = "pymtheg";

/** Whether a lock document was derived from the local cache. */
export const derivedLock = (lock: TomlTable | null | undefined) =>
  string(table(lock?.[DERIVED_TABLE])?.derived) === "local-cache";

const lockPath = (manifest: string) =>
  posix.join(posix.dirname(manifest), "Cargo.lock");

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
  return [...roots].filter((root) => !locks.has(lockPath(root))).sort();
}

/** A dependency problem the index result reports (a failed fetch). */
export type CargoNotice = {
  code: string;
  message: string;
  files: string[];
  /** Answers may be incomplete because of it (ModuleNotice). */
  incomplete?: boolean;
};

/**
 * The contexts with a derived Cargo.lock beside every workspace root that
 * has none, after fetching what the cache lacks when `fetch` is set. A
 * Cargo config that replaces sources or patches crates leaves them as they
 * are, as it leaves a committed lock's registry sources open.
 */
export async function withDerivedLocks(
  contexts: readonly Context[],
  home: string,
  options: {
    /** A cargo outside the checkout, when one was found. */
    cargo?: HostCargo | RefusedCargo | undefined;
    /** Fetch missing packages (analysis), or only read the cache. */
    fetch?: boolean;
    /**
     * A sync: what a run derived before for the same Cargo files, Cargo and
     * registry cache state is used again without asking Cargo (an explicit
     * index asks again).
     */
    reuse?: boolean;
    signal?: AbortSignal | undefined;
  } = {},
): Promise<{ contexts: Context[]; notices: CargoNotice[] }> {
  const { fetch = false, reuse = false, signal } = options;
  const cargo = usable(options.cargo);
  const derive = () =>
    deriveLocks(contexts, home, { ...options, fetch, signal });
  if (!cargo || !fetch) return strip(await derive());
  const kept = keptDerived(contexts, home, cargo);
  const reused = reuse ? kept.read() : undefined;
  if (reused) return { contexts: reused, notices: [] };
  return strip(await kept.keep(derive));
}

/**
 * The contexts `withDerivedLocks` gives a sync, when that is known without
 * asking Cargo: no lock to derive or fetch (no registry dependency, or a
 * Cargo config that replaces sources), deriving that would ask Cargo
 * nothing (no Cargo, or every workspace root locked and nothing a fetch
 * would get), or what a run derived before for the same Cargo files, Cargo
 * and registry cache state. Undefined when only Cargo could say, or when
 * deriving gave a notice the run would report.
 */
export async function knownDerivedLocks(
  contexts: readonly Context[],
  home: string,
  given: HostCargo | RefusedCargo | undefined,
  fetch: boolean,
): Promise<Context[] | undefined> {
  const cargo = usable(given);
  const overrides = configOverrides(contexts);
  if (overrides.open || overrides.names.size || !registryDependencies(contexts))
    return [...contexts];
  if (cargo && !fetch) {
    // Every unlocked root needs the answer Cargo gave offline. A member
    // inherits its workspace lock and contributes no lock of its own.
    const known = [...contexts];
    for (const root of unlockedRoots(contexts)) {
      const offline = await keptOfflineLock(root, contexts, home, cargo);
      if (!offline) return undefined;
      if ("lock" in offline)
        known.push(derivedContext(lockPath(root), offline.lock));
    }
    return known;
  }
  if (
    cargo &&
    (unlockedRoots(contexts).length > 0 ||
      contexts.some(
        (c) =>
          posix.basename(c.path) === "Cargo.lock" &&
          c.status === "clean" &&
          missingDependencySources([c], home, false).missing > 0,
      ))
  )
    return keptDerived(contexts, home, cargo).read();
  const derived = await deriveLocks(contexts, home, { cargo: given, fetch });
  return derived.notices.length || derived.asked ? undefined : derived.contexts;
}

/** The cargo that can be asked. */
const usable = (cargo: HostCargo | RefusedCargo | undefined) =>
  cargo && "path" in cargo ? cargo : undefined;
/** The derived contexts and notices, without the record of Cargo's part. */
const strip = ({ contexts, notices }: Derived) => ({ contexts, notices });

/** What `deriveLocks` gave, and whether Cargo was asked to resolve or fetch
 * (nothing is kept when it was not: no Rust workspace was resolved). */
type Derived = { contexts: Context[]; notices: CargoNotice[]; asked: boolean };

async function deriveLocks(
  contexts: readonly Context[],
  home: string,
  options: {
    cargo?: HostCargo | RefusedCargo | undefined;
    fetch: boolean;
    signal?: AbortSignal | undefined;
  },
): Promise<Derived> {
  const { fetch, signal } = options;
  const cargo = usable(options.cargo);
  const none =
    options.cargo && "refused" in options.cargo
      ? options.cargo.refused
      : "no cargo outside the checkout";
  const notices: CargoNotice[] = [];
  let asked = false;
  const overrides = configOverrides(contexts);
  if (overrides.open || overrides.names.size || !registryDependencies(contexts))
    return { contexts: [...contexts], notices, asked };
  const manifests = contexts
    .filter((c) => posix.basename(c.path) === "Cargo.toml")
    .map((c) => [c.path, c.status === "clean" ? c.text : null] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  /** Committed locks Cargo had to bring up to date, by path. */
  const replaced = new Map<string, Context>();
  const failed = (root: string, error: string) =>
    notices.push({
      code: "dependency-fetch-failed",
      incomplete: true,
      message: `cargo fetch failed for ${root}: ${error.replace(/\.$/, "")}. Links into packages missing from Cargo's cache stay unresolved.`,
      files: [root],
    });
  // Roots are asked a few at a time, each concurrent call on its own copy.
  const CONCURRENT = 4;
  const copies = Array.from({ length: CONCURRENT }, () =>
    manifestCopy(manifests, cargo?.checkout),
  );
  const fetchLocked = async (lock: Context, copy: ManifestCopy) => {
    const root = posix.join(posix.dirname(lock.path), "Cargo.toml");
    const { missing } = missingDependencySources([lock], home, false);
    if (!missing || !manifests.some(([path]) => path === root)) return;
    if (!cargo)
      return failed(
        root,
        `${none}; ${missing} missing packages are not fetched`,
      );
    asked = true;
    const result = await fetchDependencies(
      root,
      copy,
      lock.text,
      home,
      cargo,
      signal,
    );
    if (!("error" in result)) return;
    // The lock no longer matches its manifests (Cargo refuses to update it
    // under --locked). A build would update it first: fetch as Cargo then
    // does, on the copy, and read versions from the lock it writes, marked
    // derived (not a fact the checkout states).
    if (/--locked was passed/.test(result.error)) {
      const updated = await fetchDependencies(
        root,
        copy,
        lock.text,
        home,
        cargo,
        signal,
        true,
      );
      if ("lock" in updated) {
        replaced.set(lock.path, derivedContext(lock.path, updated.lock));
        return;
      }
      if ("error" in updated) return failed(root, updated.error);
    }
    failed(root, result.error);
  };
  const derive = async (
    root: string,
    copy: ManifestCopy,
  ): Promise<Context | undefined> => {
    asked ||= !!cargo;
    const offline = cargo
      ? await keptOfflineLock(root, contexts, home, cargo, () =>
          offlineLock(root, copy, home, cargo, signal),
        )
      : null;
    // Cargo counts the package as a member of an enclosing workspace.
    if (offline && "member" in offline) return undefined;
    let text = offline?.lock ?? null;
    // Cargo resolved from its index alone: the packages that lock names
    // but the cache lacks are fetched as a committed lock's are.
    if (text && cargo && fetch) {
      const { missing } = missingDependencySources(
        [{ path: lockPath(root), status: "clean", text }],
        home,
        false,
      );
      if (missing) {
        const result = await fetchDependencies(
          root,
          copy,
          text,
          home,
          cargo,
          signal,
        );
        if ("error" in result) failed(root, result.error);
      }
    }
    if (!text && cargo && fetch) {
      const result = await fetchDependencies(
        root,
        copy,
        undefined,
        home,
        cargo,
        signal,
      );
      if ("member" in result) return undefined;
      if ("lock" in result) text = result.lock;
      else failed(root, result.error);
    }
    // Versions come only from Cargo's own resolution: without it the
    // dependencies' sources are not read, and their links stay unresolved.
    if (!text && !cargo)
      failed(root, `${none}; versions without Cargo.lock are not resolved`);
    return text ? derivedContext(lockPath(root), text) : undefined;
  };
  const locks = fetch
    ? contexts.filter(
        (c) => posix.basename(c.path) === "Cargo.lock" && c.status === "clean",
      )
    : [];
  const roots = unlockedRoots(contexts);
  const derived: Context[] = [];
  try {
    for (let i = 0; i < locks.length; i += CONCURRENT)
      await Promise.all(
        locks
          .slice(i, i + CONCURRENT)
          .map((lock, slot) => fetchLocked(lock, copies[slot]!)),
      );
    for (let i = 0; i < roots.length; i += CONCURRENT)
      for (const lock of await Promise.all(
        roots
          .slice(i, i + CONCURRENT)
          .map((root, slot) => derive(root, copies[slot]!)),
      ))
        if (lock) derived.push(lock);
  } finally {
    await Promise.all(copies.map(removeManifestCopy));
  }
  return {
    contexts: [...contexts.map((c) => replaced.get(c.path) ?? c), ...derived],
    notices,
    asked,
  };
}

/** A lock Cargo resolved, marked as derived rather than committed. */
function derivedContext(path: string, text: string): Context {
  return {
    path,
    status: "clean",
    text: `${text.trimEnd()}\n\n[${DERIVED_TABLE}]\nderived = "local-cache"\n`,
  };
}

/** Whether any manifest names a dependency from a registry. */
function registryDependencies(contexts: readonly Context[]): boolean {
  for (const c of contexts) {
    if (posix.basename(c.path) !== "Cargo.toml" || c.status !== "clean")
      continue;
    const value = readToml(c.text);
    const tables = [
      ...dependencyTables(value),
      { values: table(table(value?.workspace)?.dependencies) ?? {} },
    ];
    for (const { values } of tables)
      for (const entry of Object.values(values)) {
        const t = table(entry);
        if (
          typeof entry === "string" ||
          (t && t.path === undefined && t.git === undefined)
        )
          return true;
      }
  }
  return false;
}
