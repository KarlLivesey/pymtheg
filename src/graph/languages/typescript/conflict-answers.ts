// SPDX-License-Identifier: MIT
// Whether installed typings contradict each other (extract-conflicts.ts) is
// asked of a second checker, once per program: a quarter of a second each, and
// a checkout of many loose files has hundreds of programs with a handful of
// different sets of typings. Programs that cannot differ in it share one answer.
import { createHash } from "node:crypto";
import ts from "typescript";
import type { UnitConflicts } from "./extract-conflicts.js";
import { settingsOf } from "./shared-projects.js";

/** What the parser and binder record on a file, and the program of imports. */
type Source = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  moduleAugmentations?: readonly unknown[];
  externalModuleIndicator?: unknown;
  commonJsModuleIndicator?: unknown;
  jsGlobalAugmentations?: ts.SymbolTable;
};
type Program = ts.Program & {
  getResolvedModuleFromModuleSpecifier(
    literal: ts.StringLiteralLike,
  ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
};

const texts = new WeakMap<ts.SourceFile, string>();
const textOf = (source: ts.SourceFile): string => {
  let known = texts.get(source);
  if (known === undefined) {
    known = createHash("sha256").update(source.text).digest("base64");
    texts.set(source, known);
  }
  return known;
};
/** Whether a file of the checkout says something to files that never import
 * it: then it can be part of a contradiction, or end one. */
const isHeardByAll = (source: Source): boolean =>
  (!source.externalModuleIndicator && !source.commonJsModuleIndicator) ||
  !!source.moduleAugmentations?.length ||
  !!source.jsGlobalAugmentations?.size ||
  source.statements.some(ts.isNamespaceExportDeclaration);

/** Options that say where a name leads: the key has the places themselves. */
const LEADS = ["baseUrl", "paths", "rootDirs", "typeRoots", "types"];

/**
 * All that the answer for a program rests on. Programs with the same key get
 * the same one:
 * - each installed declaration file, in the program's order (declarations
 *   merge in it): its path, its content, the package it is taken for, and the
 *   file that each of its imports leads to;
 * - the same of each file of the checkout that is heard without an import;
 * - the options, but for those that only say what is written out, which
 *   errors are reported or where a name leads.
 * Undefined, and the program asks for itself, where an installed file imports
 * one of the checkout (a linked package): that one's types can take part.
 */
export function conflictKey(
  program: ts.Program,
  packageOf: (source: ts.SourceFile) => string | undefined,
): string | undefined {
  const sources = program.getSourceFiles() as readonly Source[];
  const packages = new Map(
    sources.map((source) => [source.fileName, packageOf(source)]),
  );
  const key = createHash("sha256");
  for (const source of sources) {
    const own = packages.get(source.fileName);
    if (own === undefined && !isHeardByAll(source)) continue;
    const imports = (source.imports ?? []).map(
      (name) =>
        (program as Program).getResolvedModuleFromModuleSpecifier(name)
          ?.resolvedModule?.resolvedFileName ?? null,
    );
    if (
      own !== undefined &&
      imports.some(
        (to) =>
          to !== null && packages.has(to) && packages.get(to) === undefined,
      )
    )
      return undefined;
    key.update(
      JSON.stringify([source.fileName, own ?? null, textOf(source), imports]) +
        "\n",
    );
  }
  const options = { ...program.getCompilerOptions() };
  for (const name of LEADS) delete options[name];
  key.update(settingsOf({ options, directory: "" }, false));
  return key.digest("base64");
}

/** Answers of this process, by key: a process that stays for many edits of
 * typings forgets them all once there are so many. */
const MOST_ANSWERS = 256;
const answers = new Map<string, UnitConflicts>();
export const conflictAnswer = (key: string) => answers.get(key);
export function keepConflictAnswer(key: string, answer: UnitConflicts): void {
  if (answers.size >= MOST_ANSWERS) answers.clear();
  answers.set(key, answer);
}
