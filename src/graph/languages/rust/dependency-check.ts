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
  workspaceFor,
} from "./cargo-manifest.js";
import { matchesVersion } from "./cargo-requirement.js";
import { projectSourceFilter } from "../../commands-settings.js";
import { hostCargo } from "./cargo-run.js";
import { cargoHome, missingDependencySources } from "./dependency-source.js";
import rust from "./index.js";
import { readToml, table } from "./toml.js";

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
  const gaps: DependencyGap[] = [];
  for (const lock of contexts) {
    if (posix.basename(lock.path) !== "Cargo.lock") continue;
    const { locked, names } = missingDependencySources([lock], home, false);
    gaps.push(
      gap(
        posix.join(posix.dirname(lock.path), "Cargo.toml"),
        names,
        locked,
        "Cargo's crate cache (and Cargo.lock, if it is out of date)",
      ),
    );
  }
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
  for (const manifest of unlockedRoots(contexts)) {
    const workspaceDeps = table(
      table(byPath.get(manifest)?.value?.workspace)?.dependencies,
    );
    const missing = new Set<string>();
    let checked = 0;
    for (const doc of members.get(manifest) ?? []) {
      for (const { values } of dependencyTables(doc.value))
        for (const [alias, value] of Object.entries(values)) {
          const wanted = request(
            alias,
            typeof value === "string" ? value : (table(value) ?? {}),
            workspaceDeps,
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
    }
    gaps.push(
      gap(
        manifest,
        [...missing].sort(),
        checked,
        "Cargo's crate cache and a new Cargo.lock",
      ),
    );
  }
  return gaps;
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
