// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { compare } from "../../index.js";
import type { DependencyInputs } from "../../dependency-inputs.js";
import {
  fromVirtual,
  hasNodeModulesSegment,
  toVirtual,
} from "./project-paths.js";

/** The captured snapshot as virtual files, with workspace package links. */
export class VirtualFileSystem {
  readonly files = new Map<string, string>();
  readonly directories = new Set<string>(["/"]);
  /** Virtual node_modules/<name> directory -> real workspace package directory. */
  readonly links = new Map<string, string>();
  readonly linkDirectories = new Set<string>();
  readonly outputs = new Set<string>();
  private readonly listings = new Map<
    string,
    { files: string[]; directories: string[] }
  >();
  add(path: string, text: string) {
    const name = toVirtual(path);
    this.files.set(name, text);
    for (
      let directory = posix.dirname(name);
      !this.directories.has(directory);
      directory = posix.dirname(directory)
    )
      this.directories.add(directory);
  }
  real(path: string): string {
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
      const target = this.links.get(link);
      if (target !== undefined)
        return end < 0 ? target : posix.join(target, path.slice(end));
      if (at === 0) break;
    }
    return path;
  }
  link(path: string, target: string) {
    this.links.set(path, target);
    for (
      let directory = posix.dirname(path);
      !this.directories.has(directory) && !this.linkDirectories.has(directory);
      directory = posix.dirname(directory)
    )
      this.linkDirectories.add(directory);
  }
  fileExists = (path: string) => this.files.has(this.real(path));
  readFile = (path: string) => this.files.get(this.real(path));
  directoryExists = (path: string) =>
    this.directories.has(this.real(path)) || this.linkDirectories.has(path);
  workspaceRoute(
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
      const target = physical ?? this.links.get(link);
      if (target !== undefined)
        return { link, target, installed: physical !== undefined };
      if (directory === "/") return undefined;
    }
  }
  entries = (path: string) => {
    const directory = path === "/" ? "/" : path.replace(/\/$/, "");
    const cached = this.listings.get(directory);
    if (cached) return cached;
    const files: string[] = [];
    const directories: string[] = [];
    for (const file of this.files.keys())
      if (posix.dirname(file) === directory) files.push(posix.basename(file));
    for (const child of this.directories)
      if (child !== directory && posix.dirname(child) === directory)
        directories.push(posix.basename(child));
    const listing = {
      files: files.sort(compare),
      directories: directories.sort(compare),
    };
    this.listings.set(directory, listing);
    return listing;
  };
}

/**
 * Reads over the snapshot and the installed dependencies, as the compiler
 * and the config parser see them. Throws when the compiler no longer exposes
 * the file matcher.
 */
export function snapshotAccess(
  fs: VirtualFileSystem,
  dependencies: DependencyInputs | undefined,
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
    const installed = dependencies?.realpath(dependencyPath(name));
    if (installed !== undefined) return toVirtual(installed);
    return fs.real(name);
  };
  const fileExists = (name: string) =>
    fs.files.has(real(name)) ||
    (dependencyFile(name) &&
      (dependencies?.fileExists(dependencyPath(name)) ?? false));
  const readFile = (name: string) =>
    fs.files.get(real(name)) ??
    (dependencyFile(name)
      ? dependencies?.read(dependencyPath(name))
      : undefined);
  const directoryExists = (name: string) => {
    // The resolver preserves a directory separator on probes for ".", ".."
    // and explicit directory spellings. Snapshot directory keys omit it.
    const directory =
      name.length > 1 && name.endsWith("/") ? name.slice(0, -1) : name;
    return (
      fs.directoryExists(directory) ||
      (dependencies?.directoryExists(dependencyPath(directory)) ?? false)
    );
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
    readDirectory: (root, extensions, excludes, includes, depth) =>
      matchFiles(
        root,
        extensions,
        excludes,
        includes,
        true,
        "/",
        depth,
        fs.entries,
        (path) => path,
      ),
  };
  const physicalWorkspace = (link: string): string | false | undefined => {
    const physical = dependencies?.realpath(dependencyPath(link));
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
    parseHost,
    /** Set when the config parser reads a file through `node_modules`. */
    configRead,
    physicalWorkspace,
  };
}
export type SnapshotAccess = ReturnType<typeof snapshotAccess>;
