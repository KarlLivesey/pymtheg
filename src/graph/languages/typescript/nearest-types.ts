// SPDX-License-Identifier: MIT
// The type packages of files that no config includes. A project often leaves
// its tests out of the config that builds it, and names the packages of the
// test framework's globals in that same config (`types`). Such a file sees,
// beside every installed `@types` package, what the nearest config above it
// names. Nothing is taken away, and no other option of the config is used:
// it was not written for this file. A package that would do more than add to
// what the file has without it (added-types.ts) is left out.
import { posix } from "node:path";
import ts from "typescript";
import { type AddedPackage, addingPackages } from "./added-types.js";
import type { NodeTypesHost, ReadParse } from "./node-type-globals.js";
import { LIB_ROOT, libFile } from "./project-paths.js";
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
  if (
    configs.some(
      (group) =>
        group.failure || group.limitations.length || group.absentBases.length,
    )
  )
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

/** What an inferred project loads beside its files. */
export interface OutsideTypes {
  readonly types: readonly string[];
  /** Those of them that only its nearest config names. */
  readonly added: readonly AddedPackage[];
}
/** The packages that only add, by what was asked: a later model of the same
 * configs and packages need not ask again. */
export type KnownTypes = Map<string, ReturnType<typeof addingPackages>>;

/** What the reader needs of the project model. */
export interface TypesHost extends NodeTypesHost {
  getDirectories: (path: string) => string[];
  parse: ReadParse;
  /** The host of a project, with how it finds what files name. */
  asking: (group: ProjectGroup) => ts.CompilerHost;
}

/**
 * The type packages of every inferred project whose nearest config names some
 * it does not load by itself, by the project's name: all `@types` packages, as
 * without a config, then those the config names, found the way it finds them
 * (`typeRoots`), that are there and only add. One the project's folder would
 * not lead to is named by its file.
 */
export function nearestTypes(
  groups: readonly ProjectGroup[],
  host: TypesHost,
  known: KnownTypes,
): Map<string, OutsideTypes> {
  const configs = new Map<string, ProjectGroup[]>();
  for (const group of groups)
    if (group.config !== null)
      configs.set(group.directory, [
        ...(configs.get(group.directory) ?? []),
        group,
      ]);
  const packages = ts.createModuleResolutionCache("/", (name) => name);
  const caches = new Map<
    ts.CompilerOptions,
    ts.TypeReferenceDirectiveResolutionCache
  >();
  /** The file a type package is, asked for from a folder. */
  const fileOf = (
    name: string,
    folder: string,
    options: ts.CompilerOptions,
  ) => {
    let cache = caches.get(options);
    if (!cache)
      caches.set(
        options,
        (cache = ts.createTypeReferenceDirectiveResolutionCache(
          "/",
          (path) => path,
          options,
          packages.getPackageJsonInfoCache(),
        )),
      );
    return ts.resolveTypeReferenceDirective(
      name,
      posix.join("/", folder, "__inferred type names__.ts"),
      options,
      host,
      undefined,
      cache,
    ).resolvedTypeReferenceDirective?.resolvedFileName;
  };
  const automatic = new Map<string, ReadonlyMap<string, string>>();
  /** Every `@types` package a project in this folder loads by itself, with
   * its file. One without declarations is left out: naming it would make it
   * a missing part of the project. A folder that has none of its own loads
   * those of the folder above. */
  function automaticFrom(
    folder: string,
    options: ts.CompilerOptions,
  ): ReadonlyMap<string, string> {
    let found = automatic.get(folder);
    if (found) return found;
    found =
      folder === "." ||
      host.directoryExists(posix.join("/", folder, "node_modules/@types"))
        ? readAutomatic(folder, options)
        : automaticFrom(posix.dirname(folder), options);
    automatic.set(folder, found);
    return found;
  }
  function readAutomatic(folder: string, options: ts.CompilerOptions) {
    const names = ts.getAutomaticTypeDirectiveNames(options, {
      ...host,
      getCurrentDirectory: () => posix.join("/", folder),
    });
    return new Map(
      names.flatMap((name) => {
        const file = fileOf(name, folder, options);
        return file ? [[name, file] as const] : [];
      }),
    );
  }
  /** The packages a config adds in a folder, by the name to load each by,
   * beside those installed. */
  function named(
    config: ProjectGroup,
    folder: string,
    options: ts.CompilerOptions,
  ) {
    const installed = automaticFrom(folder, options);
    const added = new Map<string, string>();
    for (const name of config.options.types!) {
      if (installed.has(name.replace(/^@types\//, ""))) continue;
      const file = fileOf(name, config.directory, config.options);
      if (file)
        added.set(fileOf(name, folder, options) === file ? name : file, file);
    }
    return { installed, added };
  }
  const questions = new Map<string, Question>();
  let inferred: ts.CompilerOptions | undefined;
  for (const group of groups) {
    const { name, directory, roots, options } = group;
    if (name === undefined || !roots.length) continue;
    const config = namedAbove(
      configs,
      roots.map((root) => root.slice(1)),
    );
    if (!config?.options.types?.length) continue;
    // The options are the same for all inferred projects, but for `types`.
    if (!inferred) {
      inferred = { ...options };
      delete inferred.types;
    }
    const { installed, added } = named(config, directory, inferred);
    if (!added.size) continue;
    const files = [[...installed.values()].sort(), [...added.values()].sort()];
    const key = JSON.stringify(files);
    const question = questions.get(key) ?? {
      installed: files[0]!,
      packages: files[1]!,
      asked: [],
    };
    question.asked.push({ group, installed, added });
    questions.set(key, question);
  }
  const found = new Map<string, OutsideTypes>();
  const asked = [...questions.values()];
  if (!asked.length) return found;
  const question = JSON.stringify([...questions.keys()]);
  let answers = known.get(question);
  if (!answers) {
    const compiler = compilerHost(host, asked[0]!.asked[0]!.group);
    answers = addingPackages(compiler, inferred!, asked);
    known.set(question, answers);
  }
  asked.forEach(({ asked }, at) => {
    for (const { group, installed, added } of asked) {
      const adding = [...added].flatMap(([name, file]) => {
        const files = answers[at]!.get(file);
        return files ? [{ name, files }] : [];
      });
      if (adding.length)
        found.set(group.name!, {
          types: [...installed.keys(), ...adding.map(({ name }) => name)],
          added: adding,
        });
    }
  });
  return found;
}

/** The projects that ask the same: beside the same installed packages, of
 * the same ones to add. All are entry files, sorted. */
interface Question {
  readonly installed: readonly string[];
  readonly packages: readonly string[];
  readonly asked: {
    readonly group: ProjectGroup;
    readonly installed: ReadonlyMap<string, string>;
    readonly added: ReadonlyMap<string, string>;
  }[];
}

/** A host that reads each file's one parse. */
const compilerHost = (host: TypesHost, group: ProjectGroup) =>
  ({
    ...host.asking(group),
    getSourceFile: (name) =>
      name.startsWith(`${LIB_ROOT}/`) ? libFile(name) : host.parse(name),
    getDefaultLibLocation: () => LIB_ROOT,
    getDefaultLibFileName: (options) =>
      `${LIB_ROOT}/${ts.getDefaultLibFileName(options)}`,
    getNewLine: () => "\n",
    writeFile() {
      throw Error("The snapshot compiler host never writes");
    },
  }) as ts.CompilerHost;
