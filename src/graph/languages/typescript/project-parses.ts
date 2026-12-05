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
  keyFor!({ ...group.options, pathsBasePath: undefined }, affecting!);

/** What a file is parsed and bound with in `group`'s program. */
export function parseKey(
  group: ProjectGroup,
  parse: ts.ScriptTarget | ts.CreateSourceFileOptions,
): string {
  const options = optionsKey(group);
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
