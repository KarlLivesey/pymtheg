// SPDX-License-Identifier: MIT
// `pymtheg doctor`'s view of the Cargo dependencies an index reads: it makes
// them available as an index run does (cargo-derived-lock.ts: fetching what
// the cache lacks, deriving versions without Cargo.lock) and says how that
// went.
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { excludedDirectories, walkFiles } from "../../indexer-capture.js";
import { needsContext } from "../../indexer-common.js";
import { projectSourceFilter } from "../../commands-settings.js";
import { withDerivedLocks } from "./cargo-derived-lock.js";
import { hostCargo } from "./cargo-run.js";
import { cargoHome, missingDependencySources } from "./dependency-source.js";
import rust from "./index.js";

export async function checkDependencySources(
  root: string,
): Promise<{ status: "ready" | "missing"; detail: string } | undefined> {
  // The files an index reads: Git's ignore rules and graph.exclude apply.
  const filter = await projectSourceFilter(root);
  const paths = (
    await walkFiles(root, excludedDirectories(), { filter })
  ).filter((path) => needsContext(rust, path));
  if (!paths.includes("Cargo.toml")) return undefined;
  const contexts = await Promise.all(
    paths.map(async (path) => {
      try {
        const text = await readFile(join(root, path), "utf8");
        return { path, status: "clean" as const, text };
      } catch {
        return { path, status: "failed" as const, text: "" };
      }
    }),
  );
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
