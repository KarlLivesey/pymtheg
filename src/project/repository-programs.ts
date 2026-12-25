// SPDX-License-Identifier: MIT
/**
 * The repository's code, and how the user's own programs are started so that
 * none of it runs as one of them (D22). Every start of a program Pymtheg does
 * not bring itself goes through here: which program (`toolOnPath`,
 * `toolInsideCheckout`) and the environment it gets (`userEnvironment`).
 * What rustup would choose is Rust's own part (languages/rust/rustup-choice.ts).
 */
import { readFileSync, statSync } from "node:fs";
import { readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

/**
 * Whether a path is a folder or lies inside it, by file identity: levels of
 * the path are compared with the folder by device and inode, so neither
 * spelling, symlinks nor a case-insensitive or normalising file system can
 * hide it. The path as written, its nearest existing ancestor resolved, and
 * the path resolved are each walked up; any of them reaching the folder
 * counts.
 */
export async function insideFolder(
  path: string,
  folder: string,
): Promise<boolean> {
  const folderInfo = await stat(folder).catch(() => undefined);
  if (!folderInfo) return false;
  // Each level up from `start`, compared with the folder by identity.
  const reaches = async (start: string): Promise<boolean> => {
    for (let dir = start; ; ) {
      try {
        const info = await stat(dir);
        if (info.dev === folderInfo.dev && info.ino === folderInfo.ino)
          return true;
      } catch {
        /* an unreadable or missing level: keep walking up */
      }
      const parent = dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
  };
  // Three walks, any of which may reach it:
  // (1) the path as written, level by level (a link inside the folder is a
  // level of it, wherever the link points);
  if (await reaches(path)) return true;
  // (3) the path resolved, when it exists;
  try {
    if (await reaches(await realpath(path))) return true;
  } catch {
    /* not there (or a dangling link): walk (2) decides */
  }
  // (2) where a folder not made yet would be made: its nearest existing
  // ancestor, resolved through any link, a dangling one followed to where
  // it points.
  let dir = path;
  for (let links = 0; ; ) {
    try {
      dir = await realpath(dir);
      break;
    } catch {
      /* not there: a dangling link, or a level to go up from */
    }
    let target: string | undefined;
    try {
      target = await readlink(dir);
    } catch {
      /* not a link */
    }
    if (target !== undefined && ++links <= 40) {
      dir = resolve(dirname(dir), target);
      continue;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return reaches(dir);
}

/**
 * The folders whose content is the repository's: the project's own, the Git
 * work trees around it (the outermost holds the others) and, for a linked
 * worktree, the main one. Found by their `.git`, without running Git. A work
 * tree that is or holds the home folder does not count: dotfiles kept in Git
 * do not make every tool of the user's the repository's.
 */
async function repositoryFolders(root: string): Promise<string[]> {
  const folders = [root];
  const home = homedir();
  const add = async (tree: string) => {
    if (!isAbsolute(home) || !(await insideFolder(home, tree)))
      folders.push(tree);
  };
  let real = root;
  try {
    real = await realpath(root);
  } catch {
    /* a missing root holds nothing */
  }
  for (let dir = real; ; dir = dirname(dir)) {
    const git = join(dir, ".git");
    const info = statSync(git, { throwIfNoEntry: false });
    if (info) await add(dir);
    if (info?.isFile()) {
      const main = /^gitdir: (.+)[/\\]\.git[/\\]worktrees[/\\]/.exec(
        readFileSync(git, "utf8"),
      )?.[1];
      if (main) await add(resolve(dir, main));
    }
    if (dirname(dir) === dir) return folders;
  }
}

/** Whether a path is or lies inside the checkout: the repository's folders. */
export const insideCheckout = async (path: string, root: string) =>
  insideAny(path, await repositoryFolders(root));
async function insideAny(path: string, folders: readonly string[]) {
  for (const folder of folders)
    if (await insideFolder(path, folder)) return true;
  return false;
}
/** Whether a program is the checkout's: the file, or a link to it, lies
 * inside (a hard link outside does not tell). */
export async function toolInsideCheckout(
  tool: string,
  root: string,
): Promise<boolean> {
  if (await insideCheckout(dirname(tool), root)) return true;
  try {
    return await insideCheckout(dirname(await realpath(tool)), root);
  } catch {
    return false; // The caller reports a missing tool.
  }
}
/**
 * A tool on the user's PATH by name, as an absolute file path, unless it
 * resolves inside the checkout (never run: it is the repository's code).
 */
export async function toolOnPath(
  name: string,
  root: string,
): Promise<string | undefined> {
  const file = process.platform === "win32" ? `${name}.exe` : name;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, file);
    try {
      if (!statSync(path).isFile()) continue;
    } catch {
      continue;
    }
    return (await toolInsideCheckout(path, root)) ? undefined : path;
  }
}
/**
 * The environment a program of the user's is started with: theirs, its PATH
 * without the checkout's folders and without relative ones, so that what it
 * starts by name is not the repository's either.
 */
export async function userEnvironment(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Record<string, string | undefined>> {
  const outside = { ...env };
  const folders = await repositoryFolders(root);
  // Windows writes it `Path`.
  for (const name of Object.keys(env).filter((n) => /^path$/i.test(n))) {
    const kept: string[] = [];
    for (const dir of (env[name] ?? "").split(delimiter))
      if (isAbsolute(dir) && !(await insideAny(dir, folders))) kept.push(dir);
    outside[name] = kept.join(delimiter);
  }
  return outside;
}
