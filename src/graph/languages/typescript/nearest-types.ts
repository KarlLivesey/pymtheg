// SPDX-License-Identifier: MIT
// The type packages of files that no config includes. A project often leaves
// its tests out of the config that builds it, and names the packages of the
// test framework's globals in that same config (`types`). Such a file sees,
// beside every installed `@types` package, what the nearest config above it
// names. Nothing is taken away, and no other option of the config is used:
// it was not written for this file. A package that declares a global value
// another one or the library declares too is not taken: the file does not
// say which of two test frameworks runs it.
import { posix } from "node:path";
import ts from "typescript";
import {
  clash,
  globalValueReader,
  type GlobalValues,
  libraryValues,
} from "./global-values.js";
import type { NodeTypesHost } from "./node-type-globals.js";
import type { ProjectGroup } from "./project.js";

/** What a config names in `types`; undefined if it names nothing there, or
 * its settings are not all known. */
const namedIn = (group: ProjectGroup): readonly string[] | undefined =>
  group.explicitTypes && !group.failure && !group.limitations.length
    ? group.options.types
    : undefined;

/** The type packages that the nearest configs above all of these files name:
 * undefined where the configs of one folder, or of two files, disagree. */
function namedAbove(
  configs: ReadonlyMap<string, readonly ProjectGroup[]>,
  paths: readonly string[],
): { from: string; types: readonly string[] } | undefined {
  let found: { from: string; types: readonly string[] } | undefined;
  for (const path of paths) {
    let from = posix.dirname(path);
    while (!configs.has(from) && from !== ".") from = posix.dirname(from);
    const [first, ...others] = configs.get(from) ?? [];
    const types = first && namedIn(first);
    const same = (list: readonly string[] | undefined) =>
      list?.join("\n") === types?.join("\n");
    if (!types?.length || !others.every((other) => same(namedIn(other))))
      return undefined;
    if (found && (found.from !== from || !same(found.types))) return undefined;
    found = { from, types };
  }
  return found;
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
  const installed = new Map<string, readonly string[]>();
  /** Every `@types` package a project in this folder loads by itself. */
  function automaticFrom(folder: string, options: ts.CompilerOptions) {
    let names = installed.get(folder);
    if (!names)
      installed.set(
        folder,
        (names = ts.getAutomaticTypeDirectiveNames(options, {
          ...host,
          getCurrentDirectory: () => posix.join("/", folder),
        })),
      );
    return names;
  }
  /** The file a type package is, asked for from a folder. */
  const fileOf = (name: string, folder: string, options: ts.CompilerOptions) =>
    ts.resolveTypeReferenceDirective(
      name,
      posix.join("/", folder, "__inferred type names__.ts"),
      options,
      host,
    ).resolvedTypeReferenceDirective?.resolvedFileName;
  let read: ((entry: string) => GlobalValues | undefined) | undefined;
  let library: GlobalValues | undefined;
  /**
   * The names an inferred project loads: all `@types` packages, as without a
   * config, then those of the nearest config that are there, that are the
   * same file from the project's folder as from the config's, and that no
   * other of them contradicts.
   */
  return (group: ProjectGroup, paths: readonly string[]) => {
    const named = namedAbove(configs, paths);
    if (!named) return undefined;
    // An inferred project's options are the same for all of them.
    const options = group.options;
    const automatic = automaticFrom(group.directory, options);
    const entries = new Map<string, string>();
    for (const name of named.types) {
      if (automatic.includes(name.replace(/^@types\//, ""))) continue;
      const file = fileOf(name, named.from, options);
      if (file && file === fileOf(name, group.directory, options))
        entries.set(name, file);
    }
    if (!entries.size) return undefined;
    const valuesOf = (read ??= globalValueReader(host, options));
    library ??= libraryValues(options);
    const present = automatic.flatMap(
      (name) => fileOf(name, group.directory, options) ?? [],
    );
    const added = [...entries.keys()].filter((name) => {
      const file = entries.get(name)!;
      const values = valuesOf(file);
      if (!values || clash(values, library!)) return false;
      return [...present, ...entries.values()].every((other) => {
        const others = other === file ? values : valuesOf(other);
        return others !== undefined && !clash(values, others);
      });
    });
    return added.length ? [...automatic, ...added] : undefined;
  };
}
