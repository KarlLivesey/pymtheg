// SPDX-License-Identifier: MIT
/**
 * Whether a project has anything for the language modules to read, decided
 * from their claims alone (registry.ts `discoverClaims`): no module's
 * analysis is loaded. A capture (command-snapshot.ts) takes the same files.
 */
import { existsSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { needsContext } from "./command-snapshot.js";
import { close, openSqliteGraphStore } from "./store-connection.js";
import { contextInventory, hasFilesUnder } from "./store.js";
import { claimLanguage, type LanguageClaims } from "./registry.js";
import { walkEntry, type SourceFilter } from "./source-filter.js";

/** Whether a capture takes `path` (`captureFile`): a module claims it or
 * reads it as context, or its claim is refused (ambiguous). */
export function wantedPath(
  claims: readonly LanguageClaims[],
  path: string,
): boolean {
  const registry = { modules: claims };
  try {
    return !!claimLanguage(registry, path) || needsContext(registry, path);
  } catch {
    return true;
  }
}

/** Whether the tree under `root`, walked as a capture walks it, holds a
 * file a capture takes; the walk stops at the first. */
export async function hasSourceFiles(
  root: string,
  claims: readonly LanguageClaims[],
  filter: SourceFilter,
  relative = "",
  ignored = false,
): Promise<boolean> {
  const entries = await readdir(join(root, relative), { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    const decision = walkEntry(
      filter,
      path,
      entry.name,
      entry.isDirectory(),
      ignored,
    );
    if (decision.skip) continue;
    if (entry.isDirectory()) {
      if (await hasSourceFiles(root, claims, filter, path, decision.ignored))
        return true;
    } else if (entry.isFile() && wantedPath(claims, path)) return true;
  }
  return false;
}

/**
 * Whether the tree at or below `path` (a noticed change) now holds a file a
 * capture takes, read as the walk would reach it: through its folders' rules,
 * never through a link. A folder (one moved in, say) is walked.
 */
export async function hasSourceFilesAt(
  root: string,
  claims: readonly LanguageClaims[],
  filter: SourceFilter,
  path: string,
): Promise<boolean> {
  const parts = path.split("/");
  let ignored = false;
  for (let i = 0; i < parts.length; i++) {
    const at = parts.slice(0, i + 1).join("/");
    let stats;
    try {
      stats = await lstat(join(root, at));
    } catch {
      return false; // Gone: a removal adds nothing.
    }
    if (stats.isSymbolicLink()) return false;
    const last = i === parts.length - 1;
    if (!last && !stats.isDirectory()) return false;
    const decision = walkEntry(
      filter,
      at,
      parts[i]!,
      stats.isDirectory(),
      ignored,
    );
    if (decision.skip) return false;
    ignored = decision.ignored;
    if (last)
      return stats.isDirectory()
        ? hasSourceFiles(root, claims, filter, at, ignored)
        : stats.isFile() && wantedPath(claims, at);
  }
  return false;
}

/** Whether the project's graph store holds any indexed path (a source or
 * context file); true when it cannot be read, so the caller syncs as it
 * would with one. */
export function storeHoldsFiles(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const store = openSqliteGraphStore(path, undefined, { readOnly: true });
    try {
      return hasFilesUnder(store, "") || contextInventory(store).length > 0;
    } finally {
      close(store);
    }
  } catch {
    return true;
  }
}
