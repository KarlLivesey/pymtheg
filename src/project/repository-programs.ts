// SPDX-License-Identifier: MIT
/**
 * The repository's code, and how the user's own programs are started so that
 * none of it runs as one of them (D22). Every start of a program Pymtheg does
 * not bring itself goes through here: which program (`toolOnPath`,
 * `toolInsideCheckout`) and the environment it gets (`userEnvironment`).
 * What rustup would choose is Rust's own part (languages/rust/rustup-choice.ts).
 */
import { readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  resolve,
} from "node:path";

const quiet = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};
/** A folder by what it is, however it is spelled. */
const identity = (path: string) => {
  const info = quiet(() => statSync(path));
  return info && `${info.dev}:${info.ino}`;
};
/** The user's home folder; an empty HOME says no more than none. */
export const userHome = () => homedir() || userInfo().homedir;

/**
 * Some folders, each read once, and what is known to lie inside them. Made
 * for one question or one start and then let go: nothing here notices a
 * folder that is made or replaced later.
 */
interface Area {
  readonly folders: ReadonlySet<string>;
  readonly known: Map<string, boolean>;
}
const area = (folders: readonly string[]): Area => ({
  folders: new Set(folders.flatMap((folder) => identity(folder) ?? [])),
  known: new Map(),
});
/** Whether a path as written reaches one of the folders, level by level. */
function reaches(path: string, within: Area): boolean {
  const known = within.known.get(path);
  if (known !== undefined) return known;
  const parent = dirname(path);
  // An unreadable or missing level does not end the walk.
  const inside =
    within.folders.has(identity(path) ?? "") ||
    (parent !== path && reaches(parent, within));
  within.known.set(path, inside);
  return inside;
}
/**
 * Whether a path is one of the folders or lies inside one, by file identity:
 * levels of the path are compared with them by device and inode, so neither
 * spelling, symlinks nor a case-insensitive or normalising file system can
 * hide it. Three walks, any of which may reach one: (1) the path as written
 * (a link inside a folder is a level of it, wherever the link points); (2)
 * where a path not made yet would be made: its nearest existing ancestor,
 * resolved through any link, a dangling one followed to where it points; (3)
 * the path resolved, which is where (2) begins when it exists.
 */
function inside(path: string, within: Area): boolean {
  if (reaches(path, within)) return true;
  let dir = path;
  for (let links = 0; ; ) {
    const real = quiet(() => realpathSync(dir));
    if (real !== undefined) return reaches(real, within);
    const target = quiet(() => readlinkSync(dir));
    if (target !== undefined && ++links <= 40) {
      dir = resolve(dirname(dir), target);
      continue;
    }
    if (dirname(dir) === dir) return reaches(dir, within);
    dir = dirname(dir);
  }
}

/**
 * The folders whose content is the repository's: the project's own, the Git
 * work trees around it (the outermost holds the others) and, for a linked
 * worktree, the main one. Found by their `.git`, without running Git. A work
 * tree that is or holds the home folder does not count: dotfiles kept in Git
 * do not make every tool of the user's the repository's.
 */
function repository(root: string): Area {
  const folders = [root];
  const home = userHome();
  const add = (tree: string) => {
    if (!isAbsolute(home) || !inside(home, area([tree]))) folders.push(tree);
  };
  for (
    let dir = quiet(() => realpathSync(root)) ?? root;
    ;
    dir = dirname(dir)
  ) {
    const git = join(dir, ".git");
    const info = quiet(() => statSync(git));
    if (info) add(dir);
    const main =
      info?.isFile() &&
      /^gitdir: (.+)[/\\]\.git[/\\]worktrees[/\\]/.exec(
        quiet(() => readFileSync(git, "utf8")) ?? "",
      )?.[1];
    if (main) add(resolve(dir, main));
    if (dirname(dir) === dir) return area(folders);
  }
}

/** Whether a path is a folder or lies inside it (`inside`). For what the
 * user, not the repository, places: Pymtheg's own configuration and cache. */
export const insideFolder = (path: string, folder: string): boolean =>
  inside(path, area([folder]));
/** Whether a path is or lies inside the checkout: the repository's folders. */
export const insideCheckout = (path: string, root: string): boolean =>
  inside(path, repository(root));

/** Whether a program is one of the repository's: where the file itself lies.
 * A link in the checkout to a program outside is the user's (a store that an
 * environment manager links into the project). */
const ofRepository = (program: string, of: Area) =>
  inside(dirname(quiet(() => realpathSync(program)) ?? program), of);
export const toolInsideCheckout = (program: string, root: string): boolean =>
  ofRepository(program, repository(root));

/** The checkout a program is started for, and whether this machine trusts it
 * (unanswered: it does not). */
export interface Checkout {
  root: string;
  trusted: boolean;
}

/** Why a program is not started, and what to do about it. */
export const refusedTool = (name: string, path: string) =>
  `${name} at ${path} is a program of this repository; put one from outside it first on PATH`;
const refusedLink = (name: string, path: string) =>
  `${name} at ${path} is a link of this repository, which counts only in a project trusted on this machine (pymtheg init --trust); put one from outside it first on PATH`;

/**
 * The first program of a name in some folders that is not the repository's:
 * one of its own on the way is passed over. Without any, why: `refused` when
 * only the repository has one.
 */
export function outsideTool(
  name: string,
  folders: readonly string[],
  { root, trusted }: Checkout,
): { path: string } | { refused?: string } {
  const file = process.platform === "win32" ? `${name}.exe` : name;
  const of = repository(root);
  let refused: string | undefined;
  for (const folder of folders) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, file);
    if (!quiet(() => statSync(path))?.isFile()) continue;
    const link = inside(folder, of);
    const own = link ? leaves(path, of) : path;
    const users = own !== undefined && !ofRepository(own, of);
    if (users && (trusted || !link)) return { path: own };
    refused ??= (users ? refusedLink : refusedTool)(name, path);
  }
  return refused === undefined ? {} : { refused };
}
/**
 * For a trusted project only: where such a link leads is the repository's to
 * choose, also into what a dependency of its own had downloaded.
 * Where a link in the checkout leaves it, when that is a program of the same
 * name (rustup's proxies keep theirs so); undefined otherwise: a link named
 * for a tool that leads to a shell would have it run the repository's files.
 */
function leaves(path: string, of: Area): string | undefined {
  for (let at = path, links = 0; links <= 40; links++) {
    const folder = quiet(() => realpathSync(dirname(at)));
    if (folder === undefined) return undefined;
    const here = join(folder, basename(at));
    if (!inside(folder, of))
      return basename(here) === basename(path) ? here : undefined;
    const target = quiet(() => readlinkSync(here));
    if (target === undefined) return undefined;
    at = resolve(folder, target);
  }
  return undefined;
}
/** The folders of a PATH. */
export const pathFolders = (
  env: Readonly<Record<string, string | undefined>> = process.env,
) => (env.PATH ?? "").split(delimiter);
/** `outsideTool` on the user's PATH: its path, or undefined. */
export function toolOnPath(
  name: string,
  checkout: Checkout,
): string | undefined {
  const found = outsideTool(name, pathFolders(), checkout);
  return "path" in found ? found.path : undefined;
}

/**
 * The environment programs of the user's are started with: theirs, its PATH
 * without the checkout's folders and without relative ones, so that what they
 * start by name is not the repository's either. The folders of `tools`, the
 * programs chosen, come first where that took them away: they find each other
 * (in a trusted project; no program chosen for another is a link of its own).
 */
export function userEnvironment(
  { root, trusted }: Checkout,
  tools: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string | undefined> {
  const of = repository(root);
  const result = { ...env };
  // Windows writes it `Path`.
  for (const name of Object.keys(env).filter((n) => /^path$/i.test(n))) {
    const all = (env[name] ?? "").split(delimiter);
    const kept = all.filter((dir) => isAbsolute(dir) && !inside(dir, of));
    const own = tools.flatMap((tool) => {
      if (!inside(dirname(tool), of)) return [dirname(tool)];
      return trusted ? [dirname(quiet(() => realpathSync(tool)) ?? tool)] : [];
    });
    result[name] = [
      ...new Set([...own.filter((dir) => !kept.includes(dir)), ...kept]),
    ].join(delimiter);
  }
  return result;
}
