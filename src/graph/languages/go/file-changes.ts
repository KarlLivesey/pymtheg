// SPDX-License-Identifier: MIT
// Files that came or went since the last index. Such a file is an edit of one
// that declared nothing, or that declares nothing now, as long as the rest of
// the project stands as it did: what each import means and which files belong
// to a known package are asked of the resolver, before and after.
import { compare } from "../../identity.js";
import type { GraphFile, ProjectAnalysisContext } from "../../types.js";
import { directoryOf } from "./gomod.js";
import type { ImportSides } from "./incremental-imports.js";
import type { FileFact } from "./model.js";
import { originOf } from "./resolve-library.js";
import { importTargets } from "./resolve-scope.js";
import type { GoResolver } from "./resolve.js";
import type { FileInfo } from "./resolver-types.js";

const factOf = (file: GraphFile) =>
  (file.result.data as unknown as { go?: FileFact } | undefined)?.go;

/** The Go files of the last index: the edited ones as they were, without the
 * new ones and with those that are gone. */
export function filesBefore({
  files,
  previousFiles,
  removedFiles = [],
  changedFiles,
}: ProjectAnalysisContext): GraphFile[] {
  const changed = new Set(changedFiles);
  return [
    ...files.flatMap((file) => {
      const old = previousFiles?.get(file.path);
      return old ?? (changed.has(file.path) ? [] : file);
    }),
    ...removedFiles,
  ].sort((a, b) => compare(a.path, b.path));
}

/**
 * The file that holds each package's symbol, by directory and package name:
 * one that is no test before a test, a clean one before another, then the
 * first by path.
 */
export function packageHosts(files: readonly GraphFile[]): Map<string, string> {
  const hosts = new Map<string, { path: string; rank: number }>();
  for (const file of files) {
    const fact = file.result.status === "failed" ? undefined : factOf(file);
    if (fact?.package === undefined || !fact.packageRange) continue;
    const key = `${directoryOf(file.path)}\u0000${fact.package}`;
    const rank =
      (file.path.endsWith("_test.go") ? 2 : 0) +
      (file.result.status === "clean" ? 0 : 1);
    const host = hosts.get(key);
    if (
      !host ||
      rank < host.rank ||
      (rank === host.rank && file.path < host.path)
    )
      hosts.set(key, { path: file.path, rank });
  }
  return new Map([...hosts].map(([key, { path }]) => [key, path]));
}

/** What an import of `path` means in a file. */
function importMeaning(r: GoResolver, info: FileInfo, path: string): string {
  const { pkgs, ...rest } = importTargets(r, info, path);
  const keys = pkgs.map((pkg) => pkg.key);
  return JSON.stringify([keys, rest, originOf(r, info, path) ?? null]);
}

/**
 * Whether the files on both sides stand as they did: each in its package,
 * which may hold unseen declarations or not as before, and with each import
 * that it had meaning the same.
 */
export function projectStands({ before, after }: ImportSides): boolean {
  if (!before.lossyPackages.size !== !after.lossyPackages.size) return false;
  for (const info of after.files.values()) {
    const old = before.files.get(info.path);
    if (!old) continue;
    const key = info.pkg?.key;
    if (
      old.pkg?.key !== key ||
      (key !== undefined &&
        before.lossyPackages.has(key) !== after.lossyPackages.has(key))
    )
      return false;
    const had = new Set(old.fact.imports.map(({ path }) => path));
    for (const { path } of info.fact.imports)
      if (
        had.has(path) &&
        importMeaning(before, old, path) !== importMeaning(after, info, path)
      )
        return false;
  }
  return true;
}

/** The files that import a package whose symbol is in another file now. */
export function importersOfMoved(
  { after }: ImportSides,
  before: readonly GraphFile[],
  files: readonly GraphFile[],
): string[] {
  const hosts = packageHosts(before);
  const moved = new Set(
    [...packageHosts(files)]
      .filter(([key, path]) => (hosts.get(key) ?? path) !== path)
      .map(([key]) => key),
  );
  if (!moved.size) return [];
  return [...after.files.values()]
    .filter((info) =>
      info.fact.imports.some(({ path }) =>
        importTargets(after, info, path).pkgs.some((pkg) => moved.has(pkg.key)),
      ),
    )
    .map((info) => info.path);
}
