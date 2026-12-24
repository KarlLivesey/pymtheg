// SPDX-License-Identifier: MIT
// Whether projects of different folders get the same answers from the
// compiler, so that they can share a program (shared-projects.ts). Where a
// module name leads depends on the file that has it (project-resolution.ts).
// Only type packages are looked for from the folder of a project's config, in
// each `node_modules/@types` from there up (TypeScript 5.9
// `getEffectiveTypeRoots`): which there are, where each is, and where a file's
// `/// <reference types>` leads. Each is compared by its answer, an absent
// package's too. A program of such projects asks from the folder of one that
// loads the file, so what it looks for is recorded as each project's own
// program would.
import { posix } from "node:path";
import ts from "typescript";
import type { ProjectGroup, ProjectModel } from "./project.js";
import type { CompilerProgram } from "./project-view.js";

/** What the compiler looks files up with. */
export type LookupHost = ts.ModuleResolutionHost & {
  directoryExists: (path: string) => boolean;
  getDirectories: (path: string) => string[];
};
type TypeDirective = ts.ResolvedTypeReferenceDirectiveWithFailedLookupLocations;

/** The options with the folder the project's type packages are looked for
 * from, which one without a config has no file to say. */
const optionsFrom = ({ options, directory }: ProjectGroup) => ({
  ...options,
  configFilePath: posix.join("/", directory, "tsconfig.json"),
});

/** Where a type package a file names leads from the project's folder. */
export const typeDirective = (
  host: LookupHost,
  group: ProjectGroup,
  name: string,
  file: string,
  mode?: ts.ResolutionMode,
): TypeDirective =>
  ts.resolveTypeReferenceDirective(
    name,
    file,
    optionsFrom(group),
    host,
    undefined,
    undefined,
    mode,
  );
const placeOf = ({ resolvedTypeReferenceDirective }: TypeDirective) => {
  const { resolvedFileName, primary } = resolvedTypeReferenceDirective ?? {};
  return `${resolvedFileName} ${primary}`;
};

/** The type packages the project's program starts with, in its order, and
 * where each is: those the config names, or else every one there is. */
export function typesOf(host: LookupHost, group: ProjectGroup): string {
  const beside = posix.join("/", group.directory, "__inferred type names__.ts");
  return JSON.stringify(
    ts
      .getAutomaticTypeDirectiveNames(optionsFrom(group), host)
      .map((name) => [name, placeOf(typeDirective(host, group, name, beside))]),
  );
}

/** The folders a project finds packages in. */
export const foldersOf = (model: ProjectModel, { directory }: ProjectGroup) =>
  model.packageFolders(directory).join("\n");

/**
 * For each file of a program `host` is to build, one of the projects that load
 * it: the one a root belongs to, then that of the file that led to it. One
 * project stands for all that find packages in the same folders.
 */
export function loadersOf(
  model: ProjectModel,
  host: ts.CompilerHost,
  groups: readonly ProjectGroup[],
): (file: string) => ProjectGroup | undefined {
  const loaders = new Map<string, ProjectGroup>();
  const standing = new Map<string, ProjectGroup>();
  for (const group of groups) {
    const folders = foldersOf(model, group);
    if (!standing.has(folders)) standing.set(folders, group);
    for (const root of group.roots)
      if (!loaders.has(root)) loaders.set(root, standing.get(folders)!);
  }
  const leads = (from: string, to: string | undefined) => {
    const loader = loaders.get(from);
    if (to !== undefined && loader && !loaders.has(to)) loaders.set(to, loader);
  };
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => {
    const source = read(name, ...rest);
    for (const { fileName } of source?.referencedFiles ?? [])
      leads(name, posix.resolve(posix.dirname(name), fileName));
    return source;
  };
  const modules = host.resolveModuleNameLiterals?.bind(host);
  if (modules)
    host.resolveModuleNameLiterals = (names, from, ...rest) => {
      const found = modules(names, from, ...rest);
      for (const { resolvedModule } of found)
        leads(from, resolvedModule?.resolvedFileName);
      return found;
    };
  const types = host.resolveTypeReferenceDirectiveReferences?.bind(host);
  if (types)
    host.resolveTypeReferenceDirectiveReferences = (names, from, ...rest) => {
      const found = types(names, from, ...rest);
      for (const { resolvedTypeReferenceDirective: type } of found)
        leads(from, type?.resolvedFileName);
      return found;
    };
  return (file) => loaders.get(file);
}

/** Whether each type package the project's files name is, from its own
 * folder, the one that `program` has, which asked from another's for some. */
export function sameAnswers(
  program: ts.Program,
  model: ProjectModel,
  group: ProjectGroup,
  files: readonly ts.SourceFile[],
): boolean {
  let same = true;
  for (const file of files)
    if (file.typeReferenceDirectives.length)
      (program as CompilerProgram).forEachResolvedTypeReferenceDirective(
        (answer, name, mode, from) => {
          const own = typeDirective(model.lookups, group, name, from, mode);
          same &&= placeOf(own) === placeOf(answer as TypeDirective);
        },
        file,
      );
  return same;
}
