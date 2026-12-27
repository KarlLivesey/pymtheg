// SPDX-License-Identifier: MIT
// Apart from git-folders.ts, which the code graph's file filter reads: a change
// there has every project indexed again.
import { basename, resolve } from "node:path";
import {
  commonDirectory,
  gitDirectoryOf,
  workTreeRoot,
} from "./git-folders.js";

/** Git's name for the linked worktree `root` is in; none in the main checkout.
 * What is only in a linked worktree goes with it. */
export function linkedWorktree(root: string): string | undefined {
  const tree = workTreeRoot(root),
    own = tree && gitDirectoryOf(tree);
  return own && resolve(commonDirectory(own)) !== resolve(own)
    ? basename(own)
    : undefined;
}
