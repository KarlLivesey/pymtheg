// SPDX-License-Identifier: MIT
/** The other checkouts of a repository that have something. There can be
 * thousands, and most have nothing: each is asked for that by its place in
 * Git's list alone, and only those that have it are looked at as
 * `otherCheckouts` (git-folders.ts) looks at all of them, with the same names. */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import {
  commonDirectory,
  gitDirectoryOf,
  workTreeRoot,
  type OtherCheckout,
} from "./git-folders.js";

/** Looked at in one go: a few milliseconds. */
const atOnce = 100;
export async function checkoutsWith(
  root: string,
  /** Whether a project, by its root, has it. */
  has: (project: string) => boolean,
): Promise<OtherCheckout[]> {
  const tree = workTreeRoot(root),
    own = tree && gitDirectoryOf(tree);
  if (!own) return [];
  const common = commonDirectory(own),
    worktrees = join(common, "worktrees"),
    inside = relative(tree, root);
  let entries: string[];
  try {
    entries = readdirSync(worktrees).sort();
  } catch {
    return [];
  }
  /** As Git has it on both sides: its folder names the checkout, and the
   * checkout that folder. */
  const at = (path: string, folder: string): string | undefined => {
    try {
      const project = join(path, inside);
      if (!has(project)) return undefined;
      const back = gitDirectoryOf(path);
      if (back === null || realpathSync(back) !== realpathSync(folder))
        return undefined;
      // A folder that is a link out of the worktree is none of its own.
      return existsSync(project) &&
        relative(realpathSync(path), realpathSync(project)).startsWith("..")
        ? undefined
        : project;
    } catch {
      return undefined;
    }
  };
  const found: OtherCheckout[] = [];
  if (resolve(common) !== resolve(own) && basename(common) === ".git") {
    const project = at(dirname(common), common);
    if (project !== undefined) found.push({ name: "main", root: project });
  }
  for (const [i, entry] of entries.entries()) {
    // Whoever else has something to do here does not wait for thousands.
    if (i && i % atOnce === 0) await new Promise((go) => setImmediate(go));
    const folder = join(worktrees, entry);
    if (resolve(folder) === resolve(own)) continue;
    let path: string;
    try {
      path = dirname(readFileSync(join(folder, "gitdir"), "utf8").trim());
    } catch {
      continue;
    }
    const project = at(isAbsolute(path) ? path : resolve(folder, path), folder);
    if (project !== undefined)
      found.push({
        name: found.some(({ name }) => name === entry) ? `${entry}-2` : entry,
        root: project,
      });
  }
  return found;
}
