// SPDX-License-Identifier: MIT
// Parsed files one project's program hands to the next. Each project's
// program used to parse every file it loaded, so a file that many projects
// load (a package's sources, a shared declaration) was parsed once per
// project: on nestjs/nest, 225 programs parsed 2,365 files 87,107 times.
//
// The next project's program reuses a file an earlier one parsed when the
// text and everything the compiler parses and binds it with are the same
// (`parseKey`): the options TypeScript keys shared source files by (its
// document registry's `sourceFileAffectingCompilerOptions`), as far as this
// file depends on them, and the parse options the program asks with. The
// last program's files are kept, and of those before it the ones used last,
// up to a bound (`RECENT_CHARACTERS`). A project that builds a second program
// (after a compiler failure) parses afresh and shares nothing (C-52).
//
// In a session (C-45), a scoped run's parses are kept for the next run
// (`KeptParses`): the next edit of the file builds the same programs, and
// reuses each file whose text and parse key are the same, so it parses and
// binds only what changed. A full run neither records nor reuses them; a
// worker process that compared an edit before it goes on from the parses of
// its last programs (`parsesAfter`).
import { posix } from "node:path";
import { getHeapStatistics } from "node:v8";
import ts from "typescript";
import { statistics } from "./module-claims.js";
import { detachChecker, hasNodeModulesSegment } from "./project-paths.js";
import type { ProjectGroup } from "./project.js";

export interface Parsed {
  key: string;
  text: string;
  file: ts.SourceFile;
}

/** Every parse a scoped run's programs accepted, by parse key and name. */
export interface KeptParses {
  readonly files: ReadonlyMap<string, Parsed>;
  /** The heap they are estimated to take (`heapOf`). */
  readonly bytes: number;
}
/**
 * Estimated heap per character of a file's text: a parsed and bound
 * SourceFile took 28 to 34 times its text on mermaid, vite, redux-toolkit,
 * vitest and the TypeScript compiler repository, a declaration file 16 to 20.
 */
const BYTES_PER_CHARACTER = 34;
const DECLARATION_BYTES_PER_CHARACTER = 20;
/** What a kept file and its key are estimated to take. */
const heapOf = (key: string, { text, file }: Parsed): number =>
  text.length *
    (file.isDeclarationFile
      ? DECLARATION_BYTES_PER_CHARACTER
      : BYTES_PER_CHARACTER) +
  64 +
  2 * key.length;
/** No more is kept than this, by that estimate: an eighth of the heap on a
 * machine with little memory. */
const KEPT_PARSE_BYTES = Math.min(
  512 * 1024 * 1024,
  getHeapStatistics().heap_size_limit / 8,
);
/**
 * The most text of files kept for programs after the next: a twelfth of the
 * heap this process may use, by the estimate above, and no more than was
 * measured to help. The current program's files count too, so beside a
 * large program little else is kept.
 */
const RECENT_CHARACTERS = Math.min(
  20_000_000,
  getHeapStatistics().heap_size_limit / 12 / BYTES_PER_CHARACTER,
);

/** The files the last program parsed and the files the current one has. */
export interface SharedParses {
  group: ProjectGroup | undefined;
  /** The current project's files that no other project loads: those of one
   * without a config, which are taken together by what imports what. Only its
   * own programs ask for them, so they are not kept in `recent`. */
  own: ReadonlySet<string>;
  previous: Map<string, Parsed>;
  current: Map<string, Parsed>;
  /** Files of any program so far, by parse key and name, the one used last
   * at the end, and the characters of their text. */
  recent: Map<string, Parsed>;
  recentCharacters: number;
  /** Parses kept from the last scoped run, by parse key and name. */
  kept: ReadonlyMap<string, Parsed>;
  /** Every parse this analysis accepted, when it records them for keeping. */
  recorded: Map<string, Parsed> | undefined;
  /** A project built a second program (C-52): it reuses no kept parse, and
   * nothing this analysis parsed is kept. */
  rebuilt: boolean;
  /** Whether the current program is a project's second. */
  again: boolean;
}

const NONE: ReadonlySet<string> = new Set();
/** Shared parses; `kept` and recording only for a scoped run in a session. */
export const sharedParses = (
  kept?: KeptParses,
  record = false,
): SharedParses => ({
  group: undefined,
  own: NONE,
  previous: new Map(),
  current: new Map(),
  recent: new Map(),
  recentCharacters: 0,
  kept: kept?.files ?? new Map(),
  recorded: record ? new Map() : undefined,
  rebuilt: false,
  again: false,
});

/** Shared parses that begin with what another model of the same files had: the
 * files of its last program, and those used last. */
export const parsesAfter = (before: SharedParses): SharedParses => {
  detachCurrent(before);
  const { current, recent, recentCharacters } = before;
  return { ...sharedParses(), current, recent, recentCharacters };
};

const keptKey = (key: string, name: string) => `${key}\0${name}`;

/** The current program's files, without what its checker left on them. */
const detachCurrent = (shared: SharedParses): void =>
  detachChecker([...shared.current.values()].map(({ file }) => file));

/** Forgets every file, as after a compiler failure one can be half bound. */
export function forgetParses(shared: SharedParses): void {
  shared.previous = new Map();
  shared.current = new Map();
  shared.recent.clear();
  shared.recentCharacters = 0;
}

/** Marks a file as the one used last, and drops the oldest past the bound. */
function usedLast(
  shared: SharedParses,
  name: string,
  key: string,
  parsed: Parsed,
): void {
  if (shared.own.has(name)) return;
  const { recent } = shared;
  if (recent.delete(key)) shared.recentCharacters -= parsed.text.length;
  if (parsed.text.length > RECENT_CHARACTERS) return;
  recent.set(key, parsed);
  shared.recentCharacters += parsed.text.length;
  for (const [oldest, { text }] of recent) {
    if (shared.recentCharacters <= RECENT_CHARACTERS) break;
    recent.delete(oldest);
    shared.recentCharacters -= text.length;
  }
}

/** What is kept of this analysis's parses, and of those kept before it that it
 * did not use, up to the bound: installed files first, which change least,
 * then the project's own, and of each those of this analysis first. */
export function keptParses(
  shared: SharedParses,
  most = KEPT_PARSE_BYTES,
): KeptParses | undefined {
  if (!shared.recorded || shared.rebuilt) return undefined;
  detachCurrent(shared);
  const files = new Map<string, Parsed>();
  const counted = new Set<ts.SourceFile>();
  let bytes = 0;
  const keep = (from: ReadonlyMap<string, Parsed>, installed: boolean) => {
    for (const [id, parsed] of from) {
      if (hasNodeModulesSegment(parsed.file.fileName) !== installed) continue;
      if (files.has(id)) continue;
      const more = counted.has(parsed.file) ? 0 : heapOf(id, parsed);
      if (bytes + more > most) continue;
      bytes += more;
      counted.add(parsed.file);
      // The key is copied: one built from a compiler path may share memory
      // with a text nothing else keeps.
      files.set(JSON.parse(JSON.stringify(id)) as string, parsed);
    }
  };
  for (const installed of [true, false])
    for (const from of [shared.recorded, shared.kept]) keep(from, installed);
  return { files, bytes };
}

/** The compiler's internal option tables (TypeScript 5.9). */
interface OptionDeclaration {
  name: string;
}
const internals = ts as unknown as {
  optionDeclarations?: readonly OptionDeclaration[];
  sourceFileAffectingCompilerOptions?: readonly OptionDeclaration[];
  computedOptions?: Record<
    string,
    {
      computeValue?: (options: ts.CompilerOptions) => unknown;
    }
  >;
};
const computed = internals.computedOptions;
if (
  !internals.optionDeclarations ||
  !internals.sourceFileAffectingCompilerOptions ||
  !computed
)
  throw Error(
    "The pinned TypeScript compiler no longer exposes its source-file options",
  );
/**
 * The options a file is parsed and bound with and its imports collected
 * under: the compiler's own source-file options, with those that decide
 * something it records on a file without marking them (TypeScript 5.9:
 * `getIsolatedModules` decides whether a script collects its JSX runtime
 * and helper imports and whether it binds in strict mode;
 * `shouldPreserveConstEnums` how a namespace binds; `jsxFragmentFactory` the
 * fragment name the checker records; `experimentalDecorators` which
 * decorators are syntax errors in a JavaScript file). Each is keyed by its
 * effective value (`optionsKey`), which covers the options the compiler
 * computes it from. A 5.9 file records no module resolution, so resolution
 * options are the program's, not the parse's.
 */
const parseOptions = (() => {
  const known = new Set(internals.optionDeclarations.map((o) => o.name));
  const names = [
    ...internals.sourceFileAffectingCompilerOptions.map((o) => o.name),
    "isolatedModules",
    "preserveConstEnums",
    "jsxFragmentFactory",
    "experimentalDecorators",
  ];
  for (const name of names)
    if (!known.has(name))
      throw Error(`The pinned TypeScript compiler has no ${name} option`);
  // Marked by the compiler for what it emits; no tree depends on it.
  return [...new Set(names)].filter((n) => n !== "moduleResolution").sort();
})();
/**
 * The module kind decides one thing beside `moduleDetection`, which is a key
 * of its own: under Node's kinds a file's format is taken from its folder.
 */
const isNodeModule = (kind: unknown) =>
  (kind as ts.ModuleKind) >= ts.ModuleKind.Node16 &&
  (kind as ts.ModuleKind) <= ts.ModuleKind.NodeNext;

/**
 * A program of `group` begins: the last program's files become reusable.
 * A second program of the same project starts with no shared files.
 */
export function beginProgram(shared: SharedParses, group: ProjectGroup): void {
  detachCurrent(shared);
  shared.again = shared.group === group;
  if (shared.again) {
    forgetParses(shared);
    shared.rebuilt = true;
  } else {
    shared.previous = shared.current;
    shared.group = group;
    shared.own = group.config === null ? new Set(group.roots) : NONE;
  }
  shared.current = new Map();
}

/**
 * The language version as far as a parse or a binding asks for it
 * (TypeScript 5.9): which letters a name can have, and whether a function in
 * a block belongs to the block. Both change with ES2015 only. What asks for
 * a later version is the check of a regular expression's flags and groups,
 * an error no link is read from.
 */
const languageOf = (target: unknown): ts.ScriptTarget | undefined =>
  (target as ts.ScriptTarget) >= ts.ScriptTarget.ES2015 &&
  target !== ts.ScriptTarget.JSON
    ? ts.ScriptTarget.ES2015
    : (target as ts.ScriptTarget | undefined);
/**
 * Only the automatic JSX runtimes make a file with a tag a module and add
 * an import to it; the other values say how a tag is written out.
 */
const jsxOf = (jsx: unknown): unknown =>
  jsx === ts.JsxEmit.ReactJSX || jsx === ts.JsxEmit.ReactJSXDev
    ? jsx
    : undefined;

/**
 * The options `group`'s program parses and binds files with, each as the
 * compiler takes it (computed from the options it depends on), so configs
 * that mean the same share a key. Encoded as JSON: an option set to the
 * text "undefined" is not one that is unset.
 */
export const optionsKey = (group: ProjectGroup): string =>
  JSON.stringify(
    parseOptions.map((name) => {
      let value = computed[name]?.computeValue
        ? computed[name].computeValue(group.options)
        : group.options[name];
      if (name === "module") return isNodeModule(value);
      if (name === "target") value = languageOf(value);
      if (name === "jsx") value = jsxOf(value);
      return value === undefined ? null : value;
    }),
  );

/** The package.json scope the compiler asks with (internal to TypeScript). */
const scopeOf = (parse: ts.ScriptTarget | ts.CreateSourceFileOptions) =>
  typeof parse === "object"
    ? ((parse as { packageJsonScope?: { packageDirectory?: string } })
        .packageJsonScope?.packageDirectory ?? "")
    : "";

/**
 * What a file is parsed and bound with, under a program's `options` key.
 * Of the options, a declaration file's tree depends on the target alone, in
 * `parse` (TypeScript 5.9): its module kind is read from its imports and
 * exports only, no import is added to it, it is never bound in strict mode by
 * `alwaysStrict`, and the other options the binder reads only decide errors.
 */
export function parseKey(
  options: string,
  parse: ts.ScriptTarget | ts.CreateSourceFileOptions,
  declaration: boolean,
): string {
  const { languageVersion, impliedNodeFormat, jsDocParsingMode } =
    typeof parse === "object" ? parse : { languageVersion: parse };
  return `${declaration ? "declaration" : options}|${languageOf(languageVersion)}|${impliedNodeFormat}|${jsDocParsingMode}|${scopeOf(parse)}`;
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

/** An earlier or the current program's parse of `name`, if it is the same. */
export function reuseParse(
  shared: SharedParses,
  name: string,
  key: string,
  text: string,
): ts.SourceFile | undefined {
  const id = keptKey(key, name);
  const same = (parsed: Parsed | undefined) =>
    parsed?.key === key && parsed.text === text ? parsed : undefined;
  let found =
    same(shared.current.get(name)) ??
    same(shared.previous.get(name)) ??
    same(shared.recent.get(id));
  if (!found && !shared.again) {
    found = same(shared.kept.get(id));
    if (found) statistics.keptParses++;
  }
  if (!found) return undefined;
  shared.current.set(name, found);
  shared.recorded?.set(id, found);
  usedLast(shared, name, id, found);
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
  statistics.parses++;
  const parsed = { key, text, file };
  const id = keptKey(key, name);
  shared.current.set(name, parsed);
  shared.recorded?.set(id, parsed);
  usedLast(shared, name, id, parsed);
}

/** The compiler's own lookup of a `lib` file's replacement package. */
const { resolveLibrary } = ts as unknown as {
  resolveLibrary?: (
    libraryName: string,
    resolveFrom: string,
    options: ts.CompilerOptions,
    host: ts.ModuleResolutionHost,
  ) => ts.ResolvedModuleWithFailedLookupLocations;
};
if (!resolveLibrary)
  throw Error(
    "The pinned TypeScript compiler no longer exposes its library resolution",
  );

/**
 * Library resolutions of one analysis, shared by its programs. Each program
 * looks for every `lib` file's replacement package (`@typescript/lib-*`) in
 * the `node_modules` of its config's folder and of each folder above. The
 * compiler does that with options of its own, so the answer depends only on
 * the library, the folder and the snapshot, which every program of an
 * analysis shares; and a folder without a `node_modules` has its parent's.
 */
export interface LibraryResolutions {
  answers: Map<string, ts.ResolvedModuleWithFailedLookupLocations>;
  /** The folder a folder's lookups start from: itself or one above. */
  starts: Map<string, string>;
}
export const libraryResolutions = (): LibraryResolutions => ({
  answers: new Map(),
  starts: new Map(),
});

/** The nearest folder, from `folder` up, that has a `node_modules`. */
function lookupStart(
  { starts }: LibraryResolutions,
  host: ts.ModuleResolutionHost,
  folder: string,
): string {
  const passed: string[] = [];
  let start = folder;
  for (;;) {
    const known = starts.get(start);
    if (known !== undefined) {
      start = known;
      break;
    }
    passed.push(start);
    const parent = posix.dirname(start);
    if (
      parent === start ||
      host.directoryExists?.(posix.join(start, "node_modules")) !== false
    )
      break;
    start = parent;
  }
  for (const each of passed) starts.set(each, start);
  return start;
}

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
    const from = posix.join(
      lookupStart(resolutions, host, posix.dirname(resolveFrom)),
      posix.basename(resolveFrom),
    );
    const key = `${libraryName}\0${from}`;
    let resolved = resolutions.answers.get(key);
    if (!resolved) {
      // Where it was not found, only a compiler that watches asks: some
      // sixty paths for each library and folder.
      resolved = {
        ...resolveLibrary!(libraryName, from, options, host),
        failedLookupLocations: [],
      } as ts.ResolvedModuleWithFailedLookupLocations;
      resolutions.answers.set(key, resolved);
    }
    return resolved;
  };
}
