// SPDX-License-Identifier: MIT
// The type packages of files that no config includes. A project often leaves
// its tests out of the config that builds it, and names the packages of the
// test framework's globals in that same config (`types`). Such a file sees,
// beside every installed `@types` package, what the nearest config above it
// names. Nothing is taken away, and no other option of the config is used:
// it was not written for this file. Of two packages that declare the same
// global value, as two test frameworks do, neither is taken: the file does
// not say which one runs it. Nor is one that replaces a value of the library.
import { posix } from "node:path";
import ts from "typescript";
import {
  clash,
  globalValueReader,
  type GlobalValues,
  libraryValues,
  replacesLibrary,
} from "./global-values.js";
import type { NodeTypesHost } from "./node-type-globals.js";
import type { ProjectGroup } from "./project.js";

/** What tells one config's type packages from another's. */
const packagesOf = ({ options }: ProjectGroup) =>
  JSON.stringify([[...options.types!].sort(), options.typeRoots]);

/** The config that names the type packages in a folder. One that names none
 * has no say; undefined where two disagree, or where the settings of one are
 * not all known. */
function namingConfig(
  configs: readonly ProjectGroup[],
): ProjectGroup | undefined {
  if (configs.some((group) => group.failure || group.limitations.length))
    return undefined;
  const [first, ...others] = configs.filter((group) => group.explicitTypes);
  return first &&
    others.every((other) => packagesOf(other) === packagesOf(first))
    ? first
    : undefined;
}

/** The config that names the type packages for all of these files: undefined
 * where the nearest ones above two of them are in different folders. */
function namedAbove(
  configs: ReadonlyMap<string, readonly ProjectGroup[]>,
  paths: readonly string[],
): ProjectGroup | undefined {
  const folders = new Set(
    paths.map((path) => {
      let folder = posix.dirname(path);
      while (!configs.has(folder) && folder !== ".")
        folder = posix.dirname(folder);
      return folder;
    }),
  );
  const [folder] = folders;
  return folder !== undefined && folders.size === 1
    ? namingConfig(configs.get(folder) ?? [])
    : undefined;
}

/** Reads the names for one inferred project at a time. */
export function nearestTypes(
  groups: readonly ProjectGroup[],
  host: NodeTypesHost & {
    getDirectories: (path: string) => string[];
  },
) {
  const configs = new Map<string, ProjectGroup[]>();
  for (const group of groups)
    if (group.config !== null)
      configs.set(group.directory, [
        ...(configs.get(group.directory) ?? []),
        group,
      ]);
  /** The file a type package is, asked for from a folder. */
  const fileOf = (name: string, folder: string, options: ts.CompilerOptions) =>
    ts.resolveTypeReferenceDirective(
      name,
      posix.join("/", folder, "__inferred type names__.ts"),
      options,
      host,
    ).resolvedTypeReferenceDirective?.resolvedFileName;
  const installed = new Map<string, ReadonlyMap<string, string>>();
  /** Every `@types` package a project in this folder loads by itself, with
   * its file. One without declarations is left out: naming it would make it
   * a missing part of the project. */
  function automaticFrom(folder: string, options: ts.CompilerOptions) {
    let found = installed.get(folder);
    if (!found) {
      const names = ts.getAutomaticTypeDirectiveNames(options, {
        ...host,
        getCurrentDirectory: () => posix.join("/", folder),
      });
      found = new Map(
        names.flatMap((name) => {
          const file = fileOf(name, folder, options);
          return file ? [[name, file] as const] : [];
        }),
      );
      installed.set(folder, found);
    }
    return found;
  }
  let read: ((entry: string) => GlobalValues | undefined) | undefined;
  let library: ReadonlySet<string> | undefined;
  /**
   * The names an inferred project loads: all `@types` packages, as without a
   * config, then those the nearest config names, found the way it finds them
   * (`typeRoots`), that are there and that no other of them contradicts. One
   * the project's folder would not lead to is named by its file.
   */
  return (group: ProjectGroup, paths: readonly string[]) => {
    const named = namedAbove(configs, paths);
    if (!named) return undefined;
    // An inferred project's options are the same for all of them.
    const options = group.options;
    const automatic = automaticFrom(group.directory, options);
    const entries = new Map<string, string>();
    for (const name of named.options.types!) {
      if (automatic.has(name.replace(/^@types\//, ""))) continue;
      const file = fileOf(name, named.directory, named.options);
      if (file)
        entries.set(
          fileOf(name, group.directory, options) === file ? name : file,
          file,
        );
    }
    if (!entries.size) return undefined;
    const valuesOf = (read ??= globalValueReader(host, options));
    library ??= libraryValues(options);
    const added = [...entries.keys()].filter((name) => {
      const file = entries.get(name)!;
      const values = valuesOf(file);
      if (!values || replacesLibrary(values, library!)) return false;
      return [...automatic.values(), ...entries.values()].every((other) => {
        const others = other === file ? values : valuesOf(other);
        return others !== undefined && !clash(values, others);
      });
    });
    return added.length ? [...automatic.keys(), ...added] : undefined;
  };
}
