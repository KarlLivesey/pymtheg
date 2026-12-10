// SPDX-License-Identifier: MIT
/**
 * Whether a project has anything for the language modules to read, decided
 * from their claims alone (registry.ts `discoverClaims`): no module's
 * analysis is loaded. A capture (command-snapshot.ts) takes the same files.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { needsContext } from "./command-snapshot.js";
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
