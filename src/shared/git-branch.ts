// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isFileError } from "./file-errors.js";
import { gitDirectoryOf, workTreeRoot } from "./git-folders.js";

/** The branch that is checked out where `root` is, from Git's own file; none
 * where a commit is, or it cannot be read. */
export function branchOf(root: string): string | undefined {
  const tree = workTreeRoot(root),
    git = tree && gitDirectoryOf(tree);
  try {
    return git
      ? /^ref: refs\/heads\/(.+)$/m.exec(
          readFileSync(join(git, "HEAD"), "utf8"),
        )?.[1]
      : undefined;
  } catch (error) {
    if (isFileError(error)) return undefined;
    throw error;
  }
}
