// SPDX-License-Identifier: MIT
// Where a pass's decisions wait for the next one (kept-decisions.ts), for
// whoever clears them away.
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { toolchainWorkPath } from "../../../project/local-trust.js";

/** Their files' names start so. */
export const DECISIONS = "decisions-";

/** The Rust route's folder in a project's toolchain folder. */
export const rustFolder = (workDir: string) => join(workDir, "rust");

/** A whole file's name, and that of one being written. */
const OURS = new RegExp(
  `^${DECISIONS}[0-9a-f]{64}\\.jsonl(\\.[0-9a-f-]{36}\\.partial)?$`,
);

/**
 * Removes a project's kept decisions, those of a run that ended early too.
 * Only from folders of the cache's own: one that is a link leads elsewhere.
 */
export function dropDecisions(folder: string): void {
  try {
    if (![folder, dirname(folder)].every((at) => lstatSync(at).isDirectory()))
      return;
    for (const name of readdirSync(folder))
      if (OURS.test(name)) rmSync(join(folder, name), { force: true });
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
