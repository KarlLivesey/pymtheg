// SPDX-License-Identifier: MIT
// Whether a program several projects are to share gives each of them the
// answers of its own. Projects are put together by a guess (shared-projects.ts):
// this asks everything the files a project loads ask, the way its own program
// would, from its own options and folder, and compares.
import { posix } from "node:path";
import ts from "typescript";
import { count } from "../../work.js";
import type { ProjectGroup, ProjectModel } from "./project.js";
import type { CompilerProgram } from "./project-view.js";

/** What the compiler records on a file of the names it asks for. */
type Asking = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
  ambientModuleNames?: readonly string[];
};
type Module = ts.ResolvedModuleWithFailedLookupLocations;
type TypePackage = ts.ResolvedTypeReferenceDirectiveWithFailedLookupLocations;
type Program = CompilerProgram & {
  getResolvedModuleFromModuleSpecifier(
    name: ts.StringLiteralLike,
  ): Module | undefined;
  getResolvedTypeReferenceDirectiveFromTypeReferenceDirective(
    name: ts.FileReference,
    file: ts.SourceFile,
  ): TypePackage | undefined;
  getAutomaticTypeDirectiveResolutions(): {
    get(name: string, mode: undefined): TypePackage | undefined;
  };
};

/** All of an answer that a link can show: beside the file, what is noted of
 * the way it was found, an entry that is not built. */
const moduleAt = (
  found: Module | undefined,
  notes: ReturnType<ProjectModel["unbuiltEntries"]>,
) => {
  const module = found?.resolvedModule;
  return module
    ? JSON.stringify([
        module.resolvedFileName,
        !!module.isExternalLibraryImport,
        !!module.resolvedUsingTsExtension,
        notes?.get(module) ?? null,
      ])
    : "";
};
const typesAt = (found: TypePackage | undefined) => {
  const { resolvedFileName, primary } =
    found?.resolvedTypeReferenceDirective ?? {};
  return `${resolvedFileName} ${primary}`;
};
/** The file the compiler has the type packages of a config named by. */
const beside = ({ directory }: ProjectGroup) =>
  posix.join("/", directory, "__inferred type names__.ts");

/** Options by which a package finds the source of its own output. */
export const OWN_OUTPUT = [
  ...["composite", "configFilePath", "declarationDir", "outDir", "rootDir"],
];

/** The folders a project finds packages in. */
export const foldersOf = (model: ProjectModel, { directory }: ProjectGroup) =>
  model.packageFolders(directory).join("\n");

/**
 * Every type package there is for a project and where it is, named by its
 * config or not. Nothing else the compiler asks starts from the config's
 * folder (TypeScript 5.9 `getEffectiveTypeRoots`), so projects for which this
 * differs are not worth putting together.
 */
export function typePackages(model: ProjectModel, group: ProjectGroup): string {
  count("typescript.typePackagesAsked");
  const host = model.asking(group);
  const options = { ...group.options };
  delete options.types;
  const names = ts.getAutomaticTypeDirectiveNames(options, host);
  const found = host.resolveTypeReferenceDirectiveReferences!(
    names,
    beside(group),
    undefined,
    options,
    undefined,
    undefined,
  );
  return JSON.stringify(names.map((name, at) => [name, typesAt(found[at])]));
}

/**
 * Own answers by question, for the projects that ask the very same one. For a
 * module name that is: the same options, `paths` and where they start among
 * them, the same file, whose folder and package.json decide the rest, the same
 * name and mode. The options that lead a package from its output to its source
 * are left out for a file of an installed package, which asks for none of the
 * checkout as its own (TypeScript 5.9 `loadModuleFromTargetExportOrImport`, the
 * one place that reads them for a module). For a type package also the same
 * folders to find it in.
 */
export type KnownAnswers = Map<string, Map<string, string>>;

/** Whether every answer `program` has for what `files` ask, which are those
 * it holds for the project, is the project's own. */
export function verified(
  program: ts.Program,
  programHost: ts.CompilerHost,
  model: ProjectModel,
  group: ProjectGroup,
  files: readonly ts.SourceFile[],
  known: KnownAnswers,
): boolean {
  const compiler = program as Program;
  const { options } = group;
  const host = model.asking(group);
  const answersFor = (key: string) => {
    const answers = known.get(key) ?? new Map<string, string>();
    known.set(key, answers);
    return answers;
  };
  /** Compares one answer; asks for it unless a project of these options did. */
  const same = (
    answers: Map<string, string>,
    question: string,
    ask: () => string,
    has: string,
  ) => {
    let own = answers.get(question);
    if (own === undefined) answers.set(question, (own = ask()));
    return own === has;
  };
  const settings = JSON.stringify(options);
  const names = answersFor(settings);
  const installed = answersFor(
    JSON.stringify(
      Object.entries(options).filter(([name]) => !OWN_OUTPUT.includes(name)),
    ),
  );
  const types = answersFor(`${settings}\n${foldersOf(model, group)}`);
  const scopes = answersFor("package scopes");
  /** Whether the package.json a folder's files belong to, the next one above
   * them, is an installed package's: without one of its own an installed folder
   * belongs to the checkout's. */
  const isInstalled = (folder: string): boolean => {
    if (!`${folder}/`.includes("/node_modules/")) return false;
    let answer = scopes.get(folder);
    if (answer === undefined) {
      const own =
        host.fileExists(posix.join(folder, "package.json")) ||
        isInstalled(posix.dirname(folder));
      scopes.set(folder, (answer = own ? "installed" : ""));
    }
    return answer !== "";
  };
  const typePackage = (
    name: ts.FileReference | string,
    from: string,
    file?: ts.SourceFile,
  ) =>
    typesAt(
      host.resolveTypeReferenceDirectiveReferences!(
        [name],
        from,
        undefined,
        options,
        file,
        undefined,
      )[0],
    );
  const automatic = compiler.getAutomaticTypeDirectiveNames();
  const found = compiler.getAutomaticTypeDirectiveResolutions();
  return (
    same(
      types,
      "",
      () =>
        ts
          .getAutomaticTypeDirectiveNames(options, host)
          .map((name) => `${name} ${typePackage(name, beside(group))}`)
          .join("\n"),
      automatic
        .map((name) => `${name} ${typesAt(found.get(name, undefined))}`)
        .join("\n"),
    ) &&
    (files as readonly Asking[]).every(
      (file) =>
        [...(file.imports ?? []), ...(file.moduleAugmentations ?? [])].every(
          (name) =>
            // The compiler asks for none that the file itself declares, and a
            // relative one leads the same way for every project.
            ts.isIdentifier(name) ||
            ts.isExternalModuleNameRelative(name.text) ||
            file.ambientModuleNames?.includes(name.text) ||
            same(
              isInstalled(posix.dirname(file.fileName)) ? installed : names,
              `${file.fileName}\n${name.text}\n${ts.getModeForUsageLocation(file, name, options)}`,
              () =>
                moduleAt(
                  host.resolveModuleNameLiterals!(
                    [name],
                    file.fileName,
                    undefined,
                    options,
                    file,
                    undefined,
                  )[0],
                  model.unbuiltEntries(host),
                ),
              moduleAt(
                compiler.getResolvedModuleFromModuleSpecifier(name),
                model.unbuiltEntries(programHost),
              ),
            ),
        ) &&
        file.typeReferenceDirectives.every((name) =>
          same(
            types,
            `${file.fileName}\n${name.fileName}\n${name.resolutionMode ?? file.impliedNodeFormat}`,
            () => typePackage(name, file.fileName, file),
            typesAt(
              compiler.getResolvedTypeReferenceDirectiveFromTypeReferenceDirective(
                name,
                file,
              ),
            ),
          ),
        ),
    )
  );
}
