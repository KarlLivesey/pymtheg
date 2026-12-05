// SPDX-License-Identifier: MIT
// `pymtheg doctor`'s view of the Cargo dependencies an index reads: it makes
// them available as an index run does (cargo-derived-lock.ts: fetching what
// the cache lacks, deriving versions without Cargo.lock) and says how that
// went. Also the crates each workspace root declares that are not in
// Cargo's cache (cargoGaps), read only, for the question and the index
// result.
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { DependencyGap } from "../../../project/dependencies.js";
import { excludedDirectories, walkFiles } from "../../indexer-capture.js";
import { needsContext } from "../../indexer-common.js";
import { cacheListing, request } from "./cargo-cache-resolve.js";
import { unlockedRoots, withDerivedLocks } from "./cargo-derived-lock.js";
import { configOverrides } from "./cargo-lock.js";
import {
  dependencyTables,
  type ManifestDoc,
  string,
  workspaceFor,
} from "./cargo-manifest.js";
import { matchesVersion } from "./cargo-requirement.js";
import { projectSourceFilter } from "../../commands-settings.js";
import { hostCargo } from "./cargo-run.js";
import { cargoHome, missingDependencySources } from "./dependency-source.js";
import rust from "./index.js";
import { readToml, table, type TomlTable } from "./toml.js";

/** The Cargo files the Rust module reads, as clean or failed contexts. */
async function cargoContexts(root: string, paths: readonly string[]) {
  return await Promise.all(
    paths
      .filter((path) => needsContext(rust, path))
      .map(async (path) => {
        try {
          const text = await readFile(join(root, path), "utf8");
          return { path, status: "clean" as const, text };
        } catch {
          return { path, status: "failed" as const, text: "" };
        }
      }),
  );
}

/**
 * Per workspace root: with Cargo.lock, the locked registry packages with no
 * source in Cargo's cache; without one, the declared registry dependencies
 * no cached version meets. A Cargo config that replaces sources leaves
 * them unchecked, as the index leaves them unread.
 */
export async function cargoGaps(
  root: string,
  paths: readonly string[],
): Promise<DependencyGap[]> {
  if (!paths.some((path) => posix.basename(path) === "Cargo.toml")) return [];
  const contexts = await cargoContexts(root, paths);
  const overrides = configOverrides(contexts);
  if (overrides.open || overrides.names.size) return [];
  const home = cargoHome(process.env);
  const gap = (
    manifest: string,
    missing: string[],
    checked: number,
    writes: string,
  ): DependencyGap => ({
    language: "rust",
    directory: posix.dirname(manifest),
    missing,
    checked,
    command: "cargo fetch",
    writes,
    tempCopy: `Cargo's crate cache (${home})`,
  });
  const docs: ManifestDoc[] = contexts
    .filter((c) => posix.basename(c.path) === "Cargo.toml")
    .map((c) => ({
      path: c.path,
      dir: posix.dirname(c.path),
      value: c.status === "clean" ? readToml(c.text) : null,
    }));
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const listing = cacheListing(home);
  // Each package's workspace root, worked out once (not once per root).
  const members = new Map<string, ManifestDoc[]>();
  for (const doc of docs) {
    if (!table(doc.value?.package)) continue;
    const owner = workspaceFor(doc, docs, byPath).doc?.path ?? doc.path;
    members.set(owner, [...(members.get(owner) ?? []), doc]);
  }
  const workspaceDeps = (manifest: string) =>
    table(table(byPath.get(manifest)?.value?.workspace)?.dependencies);
  /** The registry dependencies a root's members declare that no cached version meets. */
  const declared = (manifest: string) => {
    const missing = new Set<string>();
    let checked = 0;
    for (const doc of members.get(manifest) ?? [])
      for (const { values } of dependencyTables(doc.value))
        for (const [alias, value] of Object.entries(values)) {
          const wanted = request(
            alias,
            typeof value === "string" ? value : (table(value) ?? {}),
            workspaceDeps(manifest),
          );
          if (!wanted) continue;
          checked++;
          if (
            !(listing.versions.get(wanted.name) ?? []).some((version) =>
              matchesVersion(wanted.requirement, version),
            )
          )
            missing.add(wanted.name);
        }
    return { missing: [...missing].sort(), checked };
  };
  const gaps: DependencyGap[] = [];
  for (const lock of contexts) {
    if (posix.basename(lock.path) !== "Cargo.lock") continue;
    const manifest = posix.join(posix.dirname(lock.path), "Cargo.toml");
    const writes = "Cargo's crate cache (and Cargo.lock, if it is out of date)";
    // A lock Cargo would update first: its pinned versions are not the
    // ones a fetch brings (cargo-derived-lock.ts), so check what the
    // manifests declare, as for a root without a lock.
    if (
      lock.status === "clean" &&
      lockOutOfDate(readToml(lock.text), manifest, members, byPath, docs)
    ) {
      const { missing, checked } = declared(manifest);
      gaps.push(gap(manifest, missing, checked, writes));
      continue;
    }
    const { locked, names } = missingDependencySources([lock], home, false);
    gaps.push(gap(manifest, names, locked, writes));
  }
  for (const manifest of unlockedRoots(contexts)) {
    const { missing, checked } = declared(manifest);
    gaps.push(
      gap(
        manifest,
        missing,
        checked,
        "Cargo's crate cache and a new Cargo.lock",
      ),
    );
  }
  return gaps;
}

/**
 * Whether a committed lock no longer matches the manifests it covers, by
 * Cargo's rule: a local package (a workspace member, or a path dependency
 * reached from one) at a version the lock does not pin, or a registry
 * dependency of one with no locked version meeting its requirement. Cargo
 * updates such a lock before it builds or fetches.
 */
function lockOutOfDate(
  lock: TomlTable | null,
  root: string,
  members: ReadonlyMap<string, ManifestDoc[]>,
  byPath: ReadonlyMap<string, ManifestDoc>,
  docs: readonly ManifestDoc[],
): boolean {
  const locked = new Map<string, TomlTable[]>();
  for (const row of Array.isArray(lock?.package) ? lock.package : []) {
    const pkg = table(row);
    const name = string(pkg?.name);
    if (pkg && name) locked.set(name, [...(locked.get(name) ?? []), pkg]);
  }
  // Members first (their dev-dependencies count); path dependencies after.
  const pending = (members.get(root) ?? []).map((doc) => ({
    doc,
    member: true,
  }));
  const seen = new Set(pending.map(({ doc }) => doc.path));
  while (pending.length) {
    const { doc, member } = pending.shift()!;
    const pkg = table(doc.value?.package);
    const name = string(pkg?.name);
    const version = string(pkg?.version);
    const local = (locked.get(name ?? "") ?? []).filter(
      (entry) => entry.source === undefined,
    );
    if (name && version && !local.some((entry) => entry.version === version))
      return true;
    const deps = table(
      table(workspaceFor(doc, docs, byPath).doc?.value?.workspace)
        ?.dependencies,
    );
    for (const { values, kind } of dependencyTables(doc.value)) {
      // Cargo does not resolve a path dependency's dev-dependencies.
      if (kind === "dev" && !member) continue;
      for (const [alias, value] of Object.entries(values)) {
        const entry = typeof value === "string" ? value : (table(value) ?? {});
        // A path dependency's optional dependencies are locked only when a
        // feature turns them on.
        if (typeof entry !== "string" && entry.optional === true && !member)
          continue;
        const path = typeof entry === "string" ? undefined : string(entry.path);
        if (path !== undefined) {
          const target = byPath.get(posix.join(doc.dir, path, "Cargo.toml"));
          if (target && !seen.has(target.path)) {
            seen.add(target.path);
            pending.push({ doc: target, member: false });
          }
          continue;
        }
        const wanted = request(alias, entry, deps);
        if (
          wanted &&
          !(locked.get(wanted.name) ?? []).some(
            (row) =>
              row.source !== undefined &&
              typeof row.version === "string" &&
              matchesVersion(wanted.requirement, row.version),
          )
        )
          return true;
      }
    }
  }
  return false;
}

export async function checkDependencySources(
  root: string,
): Promise<{ status: "ready" | "missing"; detail: string } | undefined> {
  // The files an index reads: Git's ignore rules and graph.exclude apply.
  const filter = await projectSourceFilter(root);
  const paths = (
    await walkFiles(root, excludedDirectories(), { filter })
  ).filter((path) => needsContext(rust, path));
  if (!paths.includes("Cargo.toml")) return undefined;
  const contexts = await cargoContexts(root, paths);
  const home = cargoHome(process.env);
  const prepared = await withDerivedLocks(contexts, home, {
    cargo: await hostCargo(root),
    fetch: true,
  });
  const locked = paths.some((path) => posix.basename(path) === "Cargo.lock");
  const { locked: count, missing } = missingDependencySources(
    prepared.contexts,
    home,
  );
  if (prepared.notices.length)
    return {
      status: "missing",
      detail: prepared.notices.map((n) => n.message).join(" "),
    };
  if (missing)
    return {
      status: "missing",
      detail: `${missing} of ${count} packages have no source in Cargo's cache, so links into them stay unresolved`,
    };
  return {
    status: "ready",
    detail: locked
      ? `All ${count} packages pinned in Cargo.lock have their source in Cargo's cache`
      : `No Cargo.lock; versions derived as Cargo resolves them (on a copy of the manifests), and all ${count} have their source in Cargo's cache`,
  };
}
