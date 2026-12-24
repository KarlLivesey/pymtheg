// SPDX-License-Identifier: MIT
// Where a pass's decisions wait for the next one (kept-decisions.ts), for
// whoever clears them away.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { toolchainWorkPath } from "../../../project/local-trust.js";

/** Their files' names start so. */
export const DECISIONS = "decisions-";

/** The Rust route's folder in a project's toolchain folder. */
export const rustFolder = (workDir: string) => join(workDir, "rust");

/** Removes a project's kept decisions, those of a run that ended early too. */
export function dropDecisions(folder: string): void {
  try {
    for (const name of readdirSync(folder))
      if (name.startsWith(DECISIONS))
        rmSync(join(folder, name), { force: true });
  } catch {
    /* none, or gone */
  }
}

/**
 * The same for a project whose index had no pass with the toolchain. It
 * makes no folder, and whatever is wrong with the cache is not the index's.
 */
export function dropLeftDecisions(root: string): void {
  try {
    dropDecisions(rustFolder(toolchainWorkPath(root)));
  } catch {
    /* no cache to look in */
  }
}
