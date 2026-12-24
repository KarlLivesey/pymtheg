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
import { addedTypes, type AddedTypes } from "./added-types.js";
import type { NodeTypesHost, ReadParse } from "./node-type-globals.js";
import type { ImportScan } from "./project-inferred.js";
import { hasNodeModulesSegment, LIB_ROOT, libFile } from "./project-paths.js";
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

/** What asking found, by the question, as plain values: a later model of the
 * same configs and packages need not ask again. */
export type KnownTypes = Map<string, AddedTypes>;

/** What the reader needs of the project model. */
export interface TypesHost extends NodeTypesHost {
  getDirectories: (path: string) => string[];
  parse: ReadParse;
  /** What a checkout file imports and references, if it has text. */
  scanOf: (path: string) => ImportScan | undefined;
  /** What tells a checkout file's text from another. */
  hashOf: (path: string) => string;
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
): Map<string, string[]> {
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
  const reachOf = checkoutReach(host);
  const found = new Map<string, string[]>();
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
  for (const [key, { installed, packages, asked }] of questions) {
    const options = inferred!;
    const compiler = compilerHost(host, asked[0]!.group);
    const ask = (question: string, further: readonly string[]) => {
      let answer = known.get(question);
      if (!answer)
        known.set(
          question,
          (answer = addedTypes(
            compiler,
            options,
            installed,
            packages,
            further,
          )),
        );
      return answer;
    };
    const { touching, modules, names } = ask(key, []);
    if (packages.every((file) => touching.has(file))) continue;
    const further = new Set<string>();
    const reached = asked.map(({ group }) => {
      const reach = reachOf(group.roots, options);
      const beside = [
        ...reach.installed,
        ...reach.files.filter((path) => declaresOneOf(host, path, names)),
      ];
      for (const path of beside) further.add(path);
      // A module declared by name goes before the one found by it.
      const replaced = [...reach.modules].some((name) => modules.has(name));
      return { beside, replaced };
    });
    const paths = [...further].sort();
    const { beside } = ask(
      JSON.stringify([key, paths.map((path) => [path, host.hashOf(path)])]),
      paths,
    );
    asked.forEach(({ group, installed, added }, at) => {
      const own = reached[at]!;
      const kept = own.replaced
        ? []
        : [...added].flatMap(([name, file]) =>
            touching.has(file) ||
            own.beside.some((path) => beside.get(path)?.has(file))
              ? []
              : [name],
          );
      if (kept.length) found.set(group.name!, [...installed.keys(), ...kept]);
    });
  }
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

/** Whether a checkout file can declare one of these names for others: it
 * writes the name, and is no module without a block or an assignment that
 * reaches out of it. */
function declaresOneOf(
  host: TypesHost,
  path: string,
  names: ReadonlySet<string>,
): boolean {
  const text = host.readFile(path) ?? "";
  const words = new Set(text.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu));
  if (![...names].some((name) => words.has(name)) && !text.includes("\\u"))
    return false;
  if (words.has("global") || words.has("globalThis")) return true;
  const source = host.parse(path);
  return !source || !ts.isExternalModule(source);
}

/** Follows what checkout files import and reference, each file read once. */
function checkoutReach(host: TypesHost) {
  interface Step {
    readonly next: readonly string[];
    /** The names that lead to a file, but for relative ones. */
    readonly modules: readonly string[];
  }
  const steps = new Map<string, Step>();
  let cache: ts.ModuleResolutionCache | undefined;
  const stepOf = (path: string, options: ts.CompilerOptions): Step => {
    const known = steps.get(path);
    if (known) return known;
    cache ??= ts.createModuleResolutionCache("/", (name) => name, options);
    const scan = host.scanOf(path.slice(1));
    const next: string[] = [];
    const modules: string[] = [];
    for (const name of scan?.imports ?? []) {
      const file = ts.resolveModuleName(name, path, options, host, cache)
        .resolvedModule?.resolvedFileName;
      if (file === undefined) continue;
      next.push(host.realpath(file));
      if (!ts.isExternalModuleNameRelative(name)) modules.push(name);
    }
    for (const name of scan?.references ?? [])
      next.push(ts.resolveTripleslashReference(name, path));
    for (const name of scan?.types ?? []) {
      const file = ts.resolveTypeReferenceDirective(name, path, options, host)
        .resolvedTypeReferenceDirective?.resolvedFileName;
      if (file !== undefined) next.push(host.realpath(file));
    }
    const step = { next, modules };
    steps.set(path, step);
    return step;
  };
  return (roots: readonly string[], options: ts.CompilerOptions) => {
    const files = new Set(roots);
    const installed = new Set<string>();
    const modules = new Set<string>();
    for (const path of files) {
      const step = stepOf(path, options);
      for (const name of step.modules) modules.add(name);
      for (const next of step.next)
        if (hasNodeModulesSegment(next)) installed.add(next);
        else files.add(next);
    }
    return { files: [...files], installed: [...installed], modules };
  };
}
