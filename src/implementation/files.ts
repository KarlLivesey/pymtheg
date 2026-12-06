// SPDX-License-Identifier: MIT
import { sourceFileByteLimit } from "../shared/source-limits.js";
import { opendir, realpath, lstat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { setImmediate as yieldToCoordinator } from "node:timers/promises";
import { sourceDirectoryExcluded } from "../shared/source-policy.js";

export const implementationSourcePath = (path: string) =>
  /\.(?:[cm]?[tj]s|[tj]sx)$/i.test(path);
/** What a walk found besides the paths themselves. */
export interface ImplementationWalk {
  directory: string;
  complete: boolean;
  /** The first warnings (at most 100); `warningCount` counts them all. */
  warnings: string[];
  warningCount: number;
  visitedEntries: number;
  visitedDirectories: number;
  ignoredSymlinks: number;
}
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Read-only metadata discovery of candidate TS/JS paths under `directory`:
 * each directory's files in order, then its subdirectories, depth first.
 * Each path is handed to `visit` as it is found. Nothing is capped and
 * nothing is held: memory follows the largest directory and the depth.
 * Source bytes remain the capture worker's concern.
 */
export async function walkImplementationFiles(
  root: string,
  directory: string,
  signal: AbortSignal,
  visit: (path: string) => void | Promise<void>,
  onDirectory?: (progress: {
    visitedEntries: number;
    visitedDirectories: number;
  }) => void,
): Promise<ImplementationWalk> {
  signal.throwIfAborted();
  if (
    isAbsolute(directory) ||
    directory.includes("\\") ||
    directory.split("/").includes("..")
  )
    throw Error("Choose a directory inside the project.");
  try {
    root = await realpath(root);
  } catch {
    signal.throwIfAborted();
    throw Error(
      "The project folder could not be opened. Check its path and read permission.",
    );
  }
  signal.throwIfAborted();
  let start: string;
  try {
    start = await realpath(resolve(root, directory));
  } catch {
    signal.throwIfAborted();
    throw Error(
      `Folder ${JSON.stringify(directory)} could not be opened. Choose an existing folder inside the project.`,
    );
  }
  const scope = relative(root, start).replaceAll("\\", "/") || ".";
  if (isAbsolute(scope) || scope === ".." || scope.startsWith("../"))
    throw Error("Choose a directory inside the project.");
  const warnings: string[] = [];
  let visitedEntries = 0,
    visitedDirectories = 0,
    ignoredSymlinks = 0,
    warningCount = 0,
    complete = true;
  const portable = (path: string) =>
    relative(root, path).replaceAll("\\", "/") || ".";
  const warn = (message: string) => {
    complete = false;
    warningCount++;
    if (warnings.length < 100) warnings.push(message);
  };
  // Each level of the walk: a directory's subdirectories, in order.
  const levels: { directories: string[]; next: number }[] = [
    { directories: [start], next: 0 },
  ];
  while (levels.length) {
    const level = levels.at(-1)!;
    if (level.next === level.directories.length) {
      levels.pop();
      continue;
    }
    const path = level.directories[level.next++]!;
    signal.throwIfAborted();
    const children: string[] = [],
      candidates: string[] = [];
    visitedDirectories++;
    try {
      const handle = await opendir(path);
      for await (const entry of handle) {
        signal.throwIfAborted();
        visitedEntries++;
        if (visitedEntries % 256 === 0) {
          await yieldToCoordinator();
          signal.throwIfAborted();
        }
        if (entry.isSymbolicLink()) {
          ignoredSymlinks++;
          continue;
        }
        const child = resolve(path, entry.name);
        // A name that cannot be represented, or written one per line.
        if (entry.name.includes("\uFFFD") || entry.name.includes("\n")) {
          warn("A filename could not be represented reliably; it was omitted.");
          continue;
        }
        if (entry.isDirectory() && !sourceDirectoryExcluded(entry.name))
          children.push(child);
        else if (entry.isFile() && implementationSourcePath(entry.name)) {
          const metadata = await lstat(child);
          if (metadata.size > sourceFileByteLimit) {
            warningCount++;
            if (warnings.length < 100)
              warnings.push(
                `${portable(child)} (${metadata.size} bytes) exceeds the 2 MiB code capture limit and will be omitted with partial coverage. Exclude generated/vendor bundles or split the file.`,
              );
          }
          candidates.push(portable(child));
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      if (path === start)
        throw Error(
          `Could not list the selected project directory (${code}).`,
          {
            cause: error,
          },
        );
      warn(`Could not list ${portable(path)} (${code}).`);
    }
    for (const file of candidates.sort(order)) await visit(file);
    if (children.length)
      levels.push({ directories: children.sort(order), next: 0 });
    onDirectory?.({ visitedEntries, visitedDirectories });
    signal.throwIfAborted();
  }
  if (ignoredSymlinks)
    warn(
      `${ignoredSymlinks} symbolic link${ignoredSymlinks === 1 ? " was" : "s were"} not followed. Select regular source files explicitly if needed.`,
    );
  return {
    directory: scope,
    complete,
    warnings,
    warningCount,
    visitedEntries,
    visitedDirectories,
    ignoredSymlinks,
  };
}
