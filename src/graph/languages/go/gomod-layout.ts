// SPDX-License-Identifier: MIT
/** The Go project layout: its modules and workspaces, and which owns a directory. */
import { posix } from "node:path";

/** A module path mapped to a project directory ("" is the project root). */
export interface GoModuleRoot {
  directory: string;
  path: string;
  /** A version-specific `replace` applies only to that version. */
  version?: string;
}
/**
 * A `replace` directive. `directory`: its destination inside the project; absent
 * when the destination is a module path (outside the project) or a directory
 * outside it. Every directive is kept, so precedence is decided before the
 * destination is looked at.
 */
export interface GoReplacement {
  path: string;
  version?: string;
  directory?: string;
  /** The destination is a filesystem path (relative or absolute), not a module path. */
  filesystem?: true;
}
/** A go.mod in the snapshot, with its requirements and `replace` directives. */
export interface GoModule extends GoModuleRoot {
  replacements: GoReplacement[];
  /** `require` path -> version, as written. */
  requires: Map<string, string>;
  /** The `go` directive, as written (absent: none). */
  go?: string;
  /**
   * Vendor mode (Go's default with a `go` directive of 1.14 or later and a
   * `vendor/modules.txt`): each package `vendor/modules.txt` lists, with
   * its module path. Go then loads every package outside the main module
   * from `vendor/<import path>`, for vendored code as well.
   */
  vendored?: Map<string, string>;
}
/** A go.work in the snapshot: its `use` directories and its local replacements. */
export interface GoWorkspace {
  directory: string;
  uses: string[];
  replacements: GoReplacement[];
  /**
   * A `use` directory is outside the checkout: that main module's
   * requirements are not seen, so no selected version is proven.
   */
  outside?: true;
}
export interface GoProjectLayout {
  /** Deepest directory first, so the first enclosing module is the nearest. */
  modules: GoModule[];
  workspaces: GoWorkspace[];
}

export const directoryOf = (path: string) => {
  const directory = posix.dirname(path);
  return directory === "." ? "" : directory;
};
/** Joins a project-relative directory with a relative path; undefined if it leaves the project. */
export function joinDirectory(
  base: string,
  relative: string,
): string | undefined {
  // `examples/../` normalizes to `./`: the project root, "" like `.`.
  const joined = posix
    .normalize(posix.join(base || ".", relative))
    .replace(/(.)\/$/, "$1");
  if (joined === ".." || joined.startsWith("../") || posix.isAbsolute(joined))
    return undefined;
  return joined === "." ? "" : joined;
}
/** `directory` is `root` or below it. */
export const within = (directory: string, root: string): boolean =>
  root === "" || directory === root || directory.startsWith(`${root}/`);

// A layout is fixed once read. Remember misses too for directories outside
// every module, and let the answers go with the layout on a re-index.
const owners = new WeakMap<GoProjectLayout, Map<string, GoModule | null>>();

/** The module owning a project directory: the nearest enclosing go.mod. */
export function moduleOf(
  layout: GoProjectLayout,
  directory: string,
): GoModule | undefined {
  const first = layout.modules[0];
  if (!first || first.directory === "") return first;
  let memo = owners.get(layout);
  if (!memo) {
    memo = new Map<string, GoModule | null>();
    owners.set(layout, memo);
  }
  const known = memo.get(directory);
  if (known !== undefined) return known ?? undefined;
  const owner = layout.modules.find((item) =>
    within(directory, item.directory),
  );
  memo.set(directory, owner ?? null);
  return owner;
}

/** The import path of a project directory: nearest enclosing go.mod module. */
export function importPathOf(
  layout: GoProjectLayout,
  directory: string,
): string | undefined {
  const module = moduleOf(layout, directory);
  if (!module) return undefined;
  const rest =
    module.directory === ""
      ? directory
      : directory.slice(module.directory.length + 1);
  // A vendored package's import path is its path below vendor/.
  if (module.vendored && rest.startsWith("vendor/"))
    return rest.slice("vendor/".length);
  return rest ? `${module.path}/${rest}` : module.path;
}
