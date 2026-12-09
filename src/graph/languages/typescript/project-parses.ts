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
//
// In a session (C-45), a scoped run's parses are kept for the next run
// (`KeptParses`): the next edit of the file builds the same programs, and
// reuses each file whose text and parse key are the same, so it parses and
// binds only what changed. A full run neither records nor reuses them.
import ts from "typescript";
import { statistics } from "./module-claims.js";
import type { ProjectGroup } from "./project.js";

export interface Parsed {
  key: string;
  text: string;
  file: ts.SourceFile;
}

/** Every parse a scoped run's programs accepted, by parse key and name. */
export interface KeptParses {
  readonly files: ReadonlyMap<string, Parsed>;
  /** The heap they are estimated to take (`KEPT_PARSE_BYTES_PER_CHARACTER`). */
  readonly bytes: number;
}
/**
 * Estimated heap per character of a kept file's text: a parsed and bound
 * SourceFile took 27 to 30 times its text on vitest and the TypeScript
 * compiler repository.
 */
export const KEPT_PARSE_BYTES_PER_CHARACTER = 32;
/** Above this estimate nothing is kept. */
export const KEPT_PARSE_BYTES = 512 * 1024 * 1024;

/** The files the last program parsed and the files the current one has. */
export interface SharedParses {
  group: ProjectGroup | undefined;
  previous: Map<string, Parsed>;
  current: Map<string, Parsed>;
  /** Parses kept from the last scoped run, by parse key and name. */
  kept: ReadonlyMap<string, Parsed>;
  /** Every parse this analysis accepted, when it records them for keeping. */
  recorded: Map<string, Parsed> | undefined;
  /** The texts of the distinct files recorded, in characters. */
  recordedCharacters: number;
  counted: Set<ts.SourceFile>;
  /** A project built a second program (C-52): it reuses no kept parse, and
   * nothing this analysis parsed is kept. */
  rebuilt: boolean;
  /** Whether the current program is a project's second. */
  again: boolean;
}

/** Shared parses; `kept` and recording only for a scoped run in a session. */
export const sharedParses = (
  kept?: KeptParses,
  record = false,
): SharedParses => ({
  group: undefined,
  previous: new Map(),
  current: new Map(),
  kept: kept?.files ?? new Map(),
  recorded: record ? new Map() : undefined,
  recordedCharacters: 0,
  counted: new Set(),
  rebuilt: false,
  again: false,
});

const keptKey = (key: string, name: string) => `${key}\0${name}`;

/** Records a parse for keeping, counting each file's text once. */
function record(shared: SharedParses, key: string, parsed: Parsed): void {
  if (!shared.recorded) return;
  shared.recorded.set(key, parsed);
  if (shared.counted.has(parsed.file)) return;
  shared.counted.add(parsed.file);
  shared.recordedCharacters += parsed.text.length;
}

/** The heap the recorded parses are estimated to take. */
export const recordedBytes = (shared: SharedParses): number =>
  shared.recordedCharacters * KEPT_PARSE_BYTES_PER_CHARACTER;

/** What this analysis's parses would keep, if within the bound. */
export function keptParses(shared: SharedParses): KeptParses | undefined {
  if (!shared.recorded || shared.rebuilt) return undefined;
  let bytes = recordedBytes(shared);
  if (bytes > KEPT_PARSE_BYTES) return undefined;
  // Keys are copied: one built from a compiler path may share memory with
  // a text nothing else keeps. Each counts two bytes a character.
  const files = new Map<string, Parsed>();
  for (const [key, parsed] of shared.recorded) {
    files.set(JSON.parse(JSON.stringify(key)) as string, parsed);
    bytes += 64 + 2 * key.length;
  }
  return bytes <= KEPT_PARSE_BYTES ? { files, bytes } : undefined;
}

/** The compiler's internal option tables and key (TypeScript 5.9). */
interface OptionDeclaration {
  name: string;
}
const internals = ts as unknown as {
  optionDeclarations?: readonly OptionDeclaration[];
  sourceFileAffectingCompilerOptions?: readonly OptionDeclaration[];
  computedOptions?: Record<string, { dependencies?: readonly string[] }>;
  getKeyForCompilerOptions?: (
    options: ts.CompilerOptions,
    affecting: readonly unknown[],
  ) => string;
};
const keyFor = internals.getKeyForCompilerOptions;
if (
  !internals.optionDeclarations ||
  !internals.sourceFileAffectingCompilerOptions ||
  !internals.computedOptions ||
  !keyFor
)
  throw Error(
    "The pinned TypeScript compiler no longer exposes its source-file option key",
  );
/**
 * The options a file is parsed and bound with and its imports collected
 * under: the compiler's own source-file options, with the two that its
 * import collection and binder read without marking them (TypeScript 5.9:
 * `getIsolatedModules` decides whether a script collects its JSX runtime
 * and helper imports and whether it binds in strict mode;
 * `shouldPreserveConstEnums` how a namespace binds), each with the options
 * the compiler computes it from. A file records no module resolution in
 * 5.9, so resolution options are the program's, not the parse's.
 */
const affecting = (() => {
  const declarations = new Map(
    internals.optionDeclarations.map((option) => [option.name, option]),
  );
  const names = new Set([
    ...internals.sourceFileAffectingCompilerOptions.map(
      (option) => option.name,
    ),
    "isolatedModules",
    "preserveConstEnums",
  ]);
  for (const name of names)
    for (const input of internals.computedOptions[name]?.dependencies ?? [])
      names.add(input);
  return [...names].map((name) => {
    const option = declarations.get(name);
    if (!option)
      throw Error(`The pinned TypeScript compiler has no ${name} option`);
    return option;
  });
})();

/**
 * A program of `group` begins: the last program's files become reusable.
 * A second program of the same project starts with no shared files.
 */
export function beginProgram(shared: SharedParses, group: ProjectGroup): void {
  shared.again = shared.group === group;
  if (shared.again) {
    shared.previous = new Map();
    shared.rebuilt = true;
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

/**
 * The key of programs that may share parsed library files (C-69): the
 * options files are parsed with, and the options that choose the library
 * and global type files. Libraries a file's `/// <reference lib>` or a
 * referenced project adds are not in it: what a checker attaches to any
 * cached library file is found when the analysis ends (keptLibraryFiles).
 */
export const libraryFilesKey = (group: ProjectGroup): string =>
  JSON.stringify([
    optionsKey(group),
    ...(["lib", "noLib", "libReplacement", "types", "typeRoots"] as const).map(
      (name) => group.options[name] ?? null,
    ),
  ]);

/** The package.json scope the compiler asks with (internal to TypeScript). */
const scopeOf = (parse: ts.ScriptTarget | ts.CreateSourceFileOptions) =>
  typeof parse === "object"
    ? ((parse as { packageJsonScope?: { packageDirectory?: string } })
        .packageJsonScope?.packageDirectory ?? "")
    : "";

/** What a file is parsed and bound with, under a program's `options` key. */
export function parseKey(
  options: string,
  parse: ts.ScriptTarget | ts.CreateSourceFileOptions,
): string {
  const { languageVersion, impliedNodeFormat, jsDocParsingMode } =
    typeof parse === "object" ? parse : { languageVersion: parse };
  return `${options}|${languageVersion}|${impliedNodeFormat}|${jsDocParsingMode}|${scopeOf(parse)}`;
}

/**
 * A host's own parse of a requested file, and one a variant host reuses,
 * is keyed by what the compiler derives from the request: the requested
 * name (a program sets a SourceFile's name, path and package scope to the
 * ones it asked with, so a file reached through two names, a symlink with
 * `preserveSymlinks`, is two SourceFiles), the module format it implies,
 * and its package.json scope.
 */
export function sourceKey(
  name: string,
  parse: ts.ScriptTarget | ts.CreateSourceFileOptions,
): string {
  const format =
    typeof parse === "object" ? String(parse.impliedNodeFormat) : "";
  return `${name}|${format}|${scopeOf(parse)}`;
}

/** The last or current program's parse of `name`, if it is the same. */
export function reuseParse(
  shared: SharedParses,
  name: string,
  key: string,
  text: string,
): ts.SourceFile | undefined {
  let found = shared.current.get(name) ?? shared.previous.get(name);
  if (!found || found.key !== key || found.text !== text) {
    found = shared.again ? undefined : shared.kept.get(keptKey(key, name));
    if (!found || found.text !== text) return undefined;
    statistics.keptParses++;
  }
  shared.current.set(name, found);
  record(shared, keptKey(key, name), found);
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
  const parsed = { key, text, file };
  shared.current.set(name, parsed);
  record(shared, keptKey(key, name), parsed);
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
