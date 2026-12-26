// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { compare } from "../../identity.js";
import { count } from "../../work.js";
import {
  type DependencyInputs,
  dependencyDirectories,
  dependencyDirectoryExists,
  dependencyFileExists,
  dependencyRealpath,
  readDependency,
} from "../../dependency-inputs.js";
import {
  fromVirtual,
  hasNodeModulesSegment,
  toVirtual,
} from "./project-paths.js";

/** The captured snapshot as virtual files, with workspace package links. */
export interface VirtualFileSystem {
  readonly files: Map<string, string>;
  readonly directories: Set<string>;
  /** Virtual node_modules/<name> directory -> real workspace package directory. */
  readonly links: Map<string, string>;
  readonly linkDirectories: Set<string>;
  readonly outputs: Set<string>;
  /** What each folder holds: of all folders, or empty until one is asked. */
  readonly listings: Map<string, { files: string[]; directories: string[] }>;
}

export function createVirtualFileSystem(): VirtualFileSystem {
  return {
    files: new Map(),
    directories: new Set(["/"]),
    links: new Map(),
    linkDirectories: new Set(),
    outputs: new Set(),
    listings: new Map(),
  };
}

export function addVirtualFile(
  fs: VirtualFileSystem,
  path: string,
  text: string,
) {
  const name = toVirtual(path);
  if (!fs.files.has(name)) fs.listings.clear();
  fs.files.set(name, text);
  for (
    let directory = posix.dirname(name);
    !fs.directories.has(directory);
    directory = posix.dirname(directory)
  )
    fs.directories.add(directory);
}

export function realVirtualPath(fs: VirtualFileSystem, path: string): string {
  const marker = "/node_modules/";
  for (
    let at = path.lastIndexOf(marker);
    at >= 0;
    at = path.lastIndexOf(marker, at - 1)
  ) {
    const start = at + marker.length;
    let end = path.indexOf("/", start);
    if (path[start] === "@" && end >= 0) end = path.indexOf("/", end + 1);
    const link = end === -1 ? path : path.slice(0, end);
    const target = fs.links.get(link);
    if (target !== undefined)
      return end < 0 ? target : posix.join(target, path.slice(end));
    if (at === 0) break;
  }
  return path;
}

export function linkVirtualPackage(
  fs: VirtualFileSystem,
  path: string,
  target: string,
) {
  fs.links.set(path, target);
  for (
    let directory = posix.dirname(path);
    !fs.directories.has(directory) && !fs.linkDirectories.has(directory);
    directory = posix.dirname(directory)
  )
    fs.linkDirectories.add(directory);
}

export function virtualFileExists(fs: VirtualFileSystem, path: string) {
  return fs.files.has(realVirtualPath(fs, path));
}

export function readVirtualFile(fs: VirtualFileSystem, path: string) {
  return fs.files.get(realVirtualPath(fs, path));
}

export function virtualDirectoryExists(fs: VirtualFileSystem, path: string) {
  return (
    fs.directories.has(realVirtualPath(fs, path)) ||
    fs.linkDirectories.has(path)
  );
}

export function workspaceRoute(
  fs: VirtualFileSystem,
  specifier: string,
  from: string,
  physicalWorkspace: (link: string) => string | false | undefined,
) {
  const name = /^(@[^/]+\/[^/]+|[^/@#.][^/]*)/.exec(specifier)?.[1];
  if (!name) return undefined;
  for (
    let directory = posix.dirname(toVirtual(from));
    ;
    directory = posix.dirname(directory)
  ) {
    const link = posix.join(directory, "node_modules", name);
    const physical = physicalWorkspace(link);
    if (physical === false) return undefined;
    const target = physical ?? fs.links.get(link);
    if (target !== undefined)
      return { link, target, installed: physical !== undefined };
    if (directory === "/") return undefined;
  }
}

const NOTHING = { files: [], directories: [] };
/** What a folder holds. All are listed at once: the config parser asks for
 * every folder, and to look through all files for each would take their
 * number squared. */
export function virtualEntries(fs: VirtualFileSystem, path: string) {
  const directory = path === "/" ? "/" : path.replace(/\/$/, "");
  if (!fs.listings.size) {
    count("typescript.foldersListed");
    for (const each of fs.directories)
      fs.listings.set(each, { files: [], directories: [] });
    for (const file of fs.files.keys())
      fs.listings.get(posix.dirname(file))?.files.push(posix.basename(file));
    for (const child of fs.directories)
      if (child !== "/")
        fs.listings
          .get(posix.dirname(child))
          ?.directories.push(posix.basename(child));
    for (const { files, directories } of fs.listings.values()) {
      files.sort(compare);
      directories.sort(compare);
    }
  }
  return fs.listings.get(directory) ?? NOTHING;
}

/**
 * Reads over the snapshot and the installed dependencies, as the compiler
 * and the config parser see them. Throws when the compiler no longer exposes
 * the file matcher.
 */
export function snapshotAccess(
  fs: VirtualFileSystem,
  dependencies: DependencyInputs | undefined,
  /** The files each `readDirectory` found, by its arguments. */
  matched: Map<string, readonly string[]> = new Map(),
) {
  const matchFiles = (
    ts as unknown as {
      matchFiles?: (
        path: string,
        extensions: readonly string[] | undefined,
        excludes: readonly string[] | undefined,
        includes: readonly string[] | undefined,
        useCaseSensitiveFileNames: boolean,
        currentDirectory: string,
        depth: number | undefined,
        getFileSystemEntries: (path: string) => {
          files: readonly string[];
          directories: readonly string[];
        },
        realpath: (path: string) => string,
      ) => string[];
    }
  ).matchFiles;
  if (typeof matchFiles !== "function")
    throw Error("The pinned TypeScript compiler no longer exposes matchFiles");
  const dependencyPath = (name: string) => fromVirtual(name) ?? "";
  const declarationPath = (name: string) => /\.d\.(?:ts|mts|cts)$/.test(name);
  const dependencyFile = (name: string) =>
    declarationPath(name) || name.endsWith(".json");
  const real = (name: string) => {
    if (fs.files.has(name) || fs.directories.has(name)) return name;
    // A workspace's package comes before a copy of it that is installed.
    const linked = realVirtualPath(fs, name);
    if (fs.files.has(linked) || fs.directories.has(linked)) return linked;
    const installed =
      dependencies && dependencyRealpath(dependencies, dependencyPath(name));
    if (installed !== undefined) return toVirtual(installed);
    return linked;
  };
  const fileExists = (name: string) =>
    fs.files.has(real(name)) ||
    (dependencyFile(name) &&
      dependencies !== undefined &&
      dependencyFileExists(dependencies, dependencyPath(name)));
  const readFile = (name: string) =>
    fs.files.get(real(name)) ??
    (dependencyFile(name) && dependencies
      ? readDependency(dependencies, dependencyPath(name))
      : undefined);
  const directoryExists = (name: string) => {
    // The resolver preserves a directory separator on probes for ".", ".."
    // and explicit directory spellings. Snapshot directory keys omit it.
    const directory =
      name.length > 1 && name.endsWith("/") ? name.slice(0, -1) : name;
    return (
      virtualDirectoryExists(fs, directory) ||
      (dependencies !== undefined &&
        dependencyDirectoryExists(dependencies, dependencyPath(directory)))
    );
  };
  const getDirectories = (name: string): string[] => {
    const captured = virtualEntries(fs, realVirtualPath(fs, name)).directories;
    const installed = dependencies
      ? dependencyDirectories(dependencies, dependencyPath(name))
      : [];
    return installed.length
      ? [...new Set([...captured, ...installed])]
      : captured;
  };
  const configRead = { installed: false };
  const parseHost: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    fileExists,
    readFile(name) {
      const text = readFile(name);
      // A package-name `extends` read through `node_modules`: an installed
      // file, or a captured checkout file behind a workspace link (C-39).
      if (text !== undefined && hasNodeModulesSegment(name))
        configRead.installed = true;
      return text;
    },
    readDirectory(root, extensions, excludes, includes, depth) {
      const asked = [root, extensions, excludes, includes, depth];
      const key = JSON.stringify(asked);
      let found = matched.get(key);
      if (!found) {
        found = matchFiles(
          root,
          extensions,
          excludes,
          includes,
          true,
          "/",
          depth,
          (path) => virtualEntries(fs, path),
          (path) => path,
        );
        matched.set(key, found);
      }
      return found;
    },
  };
  const physicalWorkspace = (link: string): string | false | undefined => {
    if (fs.links.has(link)) return undefined;
    const physical =
      dependencies && dependencyRealpath(dependencies, dependencyPath(link));
    if (physical === undefined) return undefined;
    if (hasNodeModulesSegment(physical)) return false;
    const path = toVirtual(physical);
    return fs.files.has(posix.join(path, "package.json")) ? path : false;
  };
  return {
    dependencyPath,
    declarationPath,
    real,
    fileExists,
    readFile,
    directoryExists,
    getDirectories,
    parseHost,
    /** Set when the config parser reads a file through `node_modules`. */
    configRead,
    physicalWorkspace,
  };
}
export type SnapshotAccess = ReturnType<typeof snapshotAccess>;
