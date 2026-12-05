// SPDX-License-Identifier: MIT
// Parsed files one project's program hands to the next. Each project's
// program used to parse every file it loaded, so a file that many projects
// load (a package's sources, a shared declaration) was parsed once per
// project: on nestjs/nest, 225 programs parsed 2,365 files 87,107 times.
//
// The next project's program reuses a file the last one parsed when the
// text and everything the compiler parses and binds it with are the same:
// the options TypeScript keys shared source files by (its document
// registry's `sourceFileAffectingCompilerOptions`) and the parse options
// the program asks with. Only the last program's files are kept, so at most
// two programs' files are alive, as when each parsed its own. A project that
// builds a second program (after a compiler failure) parses afresh and
// shares nothing (C-52).
import ts from "typescript";
import type { ProjectGroup } from "./project.js";

interface Parsed {
  key: string;
  text: string;
  file: ts.SourceFile;
}

/** The files the last program parsed and the files the current one has. */
export interface SharedParses {
  group: ProjectGroup | undefined;
  previous: Map<string, Parsed>;
  current: Map<string, Parsed>;
}

export const sharedParses = (): SharedParses => ({
  group: undefined,
  previous: new Map(),
  current: new Map(),
});

/** The compiler's internal option list and key (TypeScript 5.9). */
const internals = ts as unknown as {
  sourceFileAffectingCompilerOptions?: readonly unknown[];
  getKeyForCompilerOptions?: (
    options: ts.CompilerOptions,
    affecting: readonly unknown[],
  ) => string;
};
const affecting = internals.sourceFileAffectingCompilerOptions;
const keyFor = internals.getKeyForCompilerOptions;
if (!affecting || !keyFor)
  throw Error(
    "The pinned TypeScript compiler no longer exposes its source-file option key",
  );

/**
 * A program of `group` begins: the last program's files become reusable.
 * A second program of the same project starts with no shared files.
 */
export function beginProgram(shared: SharedParses, group: ProjectGroup): void {
  if (shared.group === group) {
    shared.previous = new Map();
  } else {
    shared.previous = shared.current;
    shared.group = group;
  }
  shared.current = new Map();
}

/**
 * The options `group`'s program parses and binds files with. pathsBasePath
 * (the config's directory) is in the compiler's key for module resolution;
 * it changes nothing in a parse.
 */
export const optionsKey = (group: ProjectGroup): string =>
  keyFor({ ...group.options, pathsBasePath: undefined }, affecting);

/** What a file is parsed and bound with, under a program's `options` key. */
export function parseKey(
  options: string,
  parse: ts.ScriptTarget | ts.CreateSourceFileOptions,
): string {
  const { languageVersion, impliedNodeFormat, jsDocParsingMode } =
    typeof parse === "object" ? parse : { languageVersion: parse };
  return `${options}|${languageVersion}|${impliedNodeFormat}|${jsDocParsingMode}`;
}

/** The last or current program's parse of `name`, if it is the same. */
export function reuseParse(
  shared: SharedParses,
  name: string,
  key: string,
  text: string,
): ts.SourceFile | undefined {
  const found = shared.current.get(name) ?? shared.previous.get(name);
  if (!found || found.key !== key || found.text !== text) return undefined;
  shared.current.set(name, found);
  return found.file;
}

/** Records a parse the program accepted. */
export function keepParse(
  shared: SharedParses,
  name: string,
  key: string,
  text: string,
  file: ts.SourceFile,
): void {
  shared.current.set(name, { key, text, file });
}

/** The compiler's library resolution and its module-resolution options. */
const resolution = ts as unknown as {
  moduleResolutionOptionDeclarations?: readonly unknown[];
  resolveLibrary?: (
    libraryName: string,
    resolveFrom: string,
    options: ts.CompilerOptions,
    host: ts.ModuleResolutionHost,
  ) => ts.ResolvedModuleWithFailedLookupLocations;
};
const resolutionOptions = resolution.moduleResolutionOptionDeclarations;
const resolveLibrary = resolution.resolveLibrary;
if (!resolutionOptions || !resolveLibrary)
  throw Error(
    "The pinned TypeScript compiler no longer exposes its library resolution",
  );

/**
 * Library resolutions of one analysis, shared by its programs. Each program
 * looked for every `lib` file's replacement package (`@typescript/lib-*`)
 * up the directories from its config, through the snapshot's dependency
 * probes: on microsoft/TypeScript's thousands of inferred programs that was
 * a tenth of the index. The answer depends only on the library, the
 * directory it is resolved from, the module-resolution options and the
 * snapshot, which every program of an analysis shares.
 */
export type LibraryResolutions = Map<
  string,
  ts.ResolvedModuleWithFailedLookupLocations
>;

/** `host.resolveLibrary`: the compiler's answer, once per analysis. */
export function sharedLibraryResolution(
  resolutions: LibraryResolutions,
  host: ts.ModuleResolutionHost,
): (
  libraryName: string,
  resolveFrom: string,
  options: ts.CompilerOptions,
) => ts.ResolvedModuleWithFailedLookupLocations {
  return (libraryName, resolveFrom, options) => {
    const key = `${libraryName}\0${resolveFrom}\0${keyFor!(options, resolutionOptions!)}`;
    let resolved = resolutions.get(key);
    if (!resolved) {
      resolved = resolveLibrary!(libraryName, resolveFrom, options, host);
      resolutions.set(key, resolved);
    }
    return resolved;
  };
}

/** The module-resolution options key of `options` (the compiler's own). */
export const resolutionKey = (options: ts.CompilerOptions): string =>
  keyFor(options, resolutionOptions);

/**
 * Module and type-reference resolution caches of one analysis, by the
 * programs' module-resolution options. Each program built its own, so a
 * package's imports were resolved again, through the snapshot's dependency
 * probes, by every program that loaded it: on withastro/astro (installed)
 * that was 137 s. A resolution depends only on the name, the containing
 * file, the mode, the redirected reference and those options, and every
 * program of an analysis shares the snapshot; the compiler's caches key the
 * rest (its solution builder shares one cache across projects).
 */
export type ResolutionCaches = Map<
  string,
  {
    modules: ts.ModuleResolutionCache;
    types: ts.TypeReferenceDirectiveResolutionCache;
  }
>;
