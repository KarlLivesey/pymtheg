// SPDX-License-Identifier: MIT
/** Where a checkout and its Git folders are, read from Git's own files: no Git
 * is started, so it holds for a folder nobody has trusted. */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

/** The nearest folder at or above `start` holding `.git` (a folder or a file). */
export function workTreeRoot(start: string): string | null {
  for (let at = resolve(start); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/** The work tree's Git folder: `.git`, or the folder a `.git` file names. */
export function gitDirectoryOf(root: string): string | null {
  const dotGit = join(root, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
    const named = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    return named ? resolve(root, named[1]!) : null;
  } catch {
    return null;
  }
}

/** Where shared files such as `info/exclude` live (a linked worktree's main Git folder). */
export function commonDirectory(gitDirectory: string): string {
  try {
    const named = readFileSync(join(gitDirectory, "commondir"), "utf8").trim();
    return resolve(gitDirectory, named);
  } catch {
    return gitDirectory;
  }
}

/** Git's name for the linked worktree `root` is in; none in the main checkout.
 * What is only in a linked worktree goes with it. */
export function linkedWorktree(root: string): string | undefined {
  const tree = workTreeRoot(root),
    own = tree && gitDirectoryOf(tree);
  return own && resolve(commonDirectory(own)) !== resolve(own)
    ? basename(own)
    : undefined;
}

/** Another checkout of the same repository on this machine. */
export interface OtherCheckout {
  /** `main`, or the name Git has for the worktree. */
  name: string;
  /** The folder in it that is this project. */
  root: string;
}
/** The other checkouts of the repository `root` is in. One counts only if it
 * and the repository name each other; so does this one, since a folder with a
 * `.git` file of its own making could name any repository. `unread` are those
 * that are there and cannot be looked at. */
export function otherCheckouts(root: string): {
  others: OtherCheckout[];
  unread: string[];
} {
  const none = { others: [], unread: [] };
  const tree = workTreeRoot(root),
    own = tree && gitDirectoryOf(tree);
  if (!own) return none;
  const common = commonDirectory(own),
    worktrees = join(common, "worktrees");
  const isLinked = resolve(common) !== resolve(own);
  let entries: string[];
  try {
    entries = readdirSync(worktrees).sort();
  } catch {
    return none;
  }
  const listed = (entry: string) => {
    const file = join(worktrees, entry, "gitdir");
    if (!lstatSync(file).isFile()) return undefined;
    const path = dirname(readFileSync(file, "utf8").trim());
    return isAbsolute(path) ? path : resolve(worktrees, entry, path);
  };
  const isSame = (a: string, b: string) => realpathSync(a) === realpathSync(b);
  const found: OtherCheckout[] = [],
    unread: string[] = [];
  let isKnown = !isLinked;
  const look = (name: string, path: string | undefined, folder: string) => {
    try {
      if (path === undefined || !lstatSync(path).isDirectory()) return;
      const back = gitDirectoryOf(path);
      if (back === null) {
        // It may be there and closed to us, or be no checkout any more.
        lstatSync(join(path, ".git"));
        return;
      }
      if (!isSame(back, folder)) return;
      if (isSame(path, tree)) isKnown = true;
      else {
        const project = join(path, relative(tree, root));
        // A folder that is a link out of the worktree is none of its own.
        if (
          existsSync(project) &&
          relative(realpathSync(path), realpathSync(project)).startsWith("..")
        )
          return;
        let own = name;
        for (let n = 2; found.some((one) => one.name === own); n++)
          own = `${name}-${n}`;
        found.push({ name: own, root: project });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        unread.push(path!);
    }
  };
  if (isLinked && basename(common) === ".git")
    look("main", dirname(common), common);
  for (const entry of entries) {
    let path: string | undefined;
    try {
      path = listed(entry);
    } catch {
      continue;
    }
    look(entry, path, join(worktrees, entry));
  }
  return isKnown ? { others: found, unread } : none;
}
