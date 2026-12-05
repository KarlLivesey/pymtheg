// SPDX-License-Identifier: MIT
import { sourceFileByteLimit } from "../shared/source-limits.js";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  rmSync,
} from "node:fs";
import { opendir, realpath, lstat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setImmediate as yieldToCoordinator } from "node:timers/promises";
import { sourceDirectoryExcluded } from "../shared/source-policy.js";
import { userCacheDirectory } from "../project/local-trust.js";
import { implementationFilesQuerySchema } from "./protocol.js";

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

/**
 * One discovery, pinned for paging: its paths are kept on disk, one per
 * line, in the user's cache folder, so a page neither walks again nor holds
 * the whole list. `id` hashes the paths and the walk's summary.
 */
export interface ImplementationFileInventory extends ImplementationWalk {
  id: string;
  count: number;
  file: string;
}
async function takeInventory(
  root: string,
  directory: string,
  signal: AbortSignal,
): Promise<ImplementationFileInventory> {
  const folder = join(userCacheDirectory(), "implementation-inventories");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `${randomUUID()}.txt`);
  const out = createWriteStream(file, { mode: 0o600 });
  const digest = createHash("sha256");
  let count = 0;
  try {
    const walk = await walkImplementationFiles(
      root,
      directory,
      signal,
      async (path) => {
        count++;
        digest.update(`${path}\n`);
        if (!out.write(`${path}\n`)) await once(out, "drain");
      },
    );
    await new Promise<void>((done, fail) =>
      out.end((error?: Error | null) => (error ? fail(error) : done())),
    );
    digest.update(JSON.stringify(walk));
    return { id: digest.digest("hex"), count, file, ...walk };
  } catch (error) {
    out.destroy();
    rmSync(file, { force: true });
    throw error;
  }
}
const dropInventory = (inventory: ImplementationFileInventory) =>
  rmSync(inventory.file, { force: true });

/** Session-scoped metadata pages; a page never performs another directory scan. */
export interface ImplementationFileCatalog {
  readonly root: string;
  readonly inventories: Map<string, ImplementationFileInventory>;
}
export function createImplementationFileCatalog(
  root: string,
): ImplementationFileCatalog {
  return { root, inventories: new Map() };
}
export async function implementationFilePage(
  catalog: ImplementationFileCatalog,
  value: unknown,
  signal: AbortSignal,
) {
  const query = implementationFilesQuerySchema.parse(value);
  signal.throwIfAborted();
  const inventory = query.inventoryId
    ? catalog.inventories.get(query.inventoryId)
    : await takeInventory(catalog.root, query.directory ?? ".", signal);
  if (!inventory)
    throw Error(
      "This code-file inventory expired. Refresh the file list and use its new inventoryId.",
    );
  if (
    query.inventoryId &&
    query.directory !== undefined &&
    query.directory !== inventory.directory
  )
    throw Error(
      "This inventory belongs to another directory. Refresh before changing its scope.",
    );
  if (!query.inventoryId) {
    // The same walk taken again: its earlier file goes, this one is kept.
    const earlier = catalog.inventories.get(inventory.id);
    if (earlier) dropInventory(earlier);
    catalog.inventories.delete(inventory.id);
    catalog.inventories.set(inventory.id, inventory);
    while (catalog.inventories.size > 3) {
      const oldest = catalog.inventories.keys().next().value!;
      dropInventory(catalog.inventories.get(oldest)!);
      catalog.inventories.delete(oldest);
    }
  }
  const match = query.query.toLowerCase(),
    page: string[] = [];
  let total = 0,
    line = 0;
  for await (const path of createInterface({
    input: createReadStream(inventory.file, "utf8"),
    crlfDelay: Infinity,
  })) {
    if (line++ % 256 === 0) {
      await yieldToCoordinator();
      signal.throwIfAborted();
    }
    if (!path.toLowerCase().includes(match)) continue;
    if (total >= query.offset && page.length < query.limit) page.push(path);
    total++;
  }
  return {
    inventoryId: inventory.id,
    directory: inventory.directory,
    query: query.query,
    files: page,
    total,
    inventoryTotal: inventory.count,
    offset: query.offset,
    nextOffset:
      query.offset + page.length < total ? query.offset + page.length : null,
    complete: inventory.complete,
    warnings: inventory.warnings,
    warningCount: inventory.warningCount,
    visitedEntries: inventory.visitedEntries,
    visitedDirectories: inventory.visitedDirectories,
    ignoredSymlinks: inventory.ignoredSymlinks,
    meaning:
      "Candidate regular TS/JS paths only. Contents were not read or checked. Hidden, dependency and generated directories are excluded; capture revalidates selected files.",
  };
}
export function clearImplementationFileCatalog(
  catalog: ImplementationFileCatalog,
) {
  for (const inventory of catalog.inventories.values())
    dropInventory(inventory);
  catalog.inventories.clear();
}
