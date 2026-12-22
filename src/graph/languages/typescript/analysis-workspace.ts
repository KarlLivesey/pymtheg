// SPDX-License-Identifier: MIT
// The files of a program that can see others, by its imports.
import { posix } from "node:path";
import ts from "typescript";
import { fromVirtual } from "./project.js";

/**
 * The checkout files of `program` that can see the files `seeds` (program
 * file names): the seeds themselves and every file that imports one of
 * them, directly or through other files (an import, an import type, a
 * `require` or `import()` the compiler collects, a module declaration's
 * name, or a `/// <reference path>`), by the program's module resolution.
 * A module augmentation reaches the files that can see the module it
 * augments: with `augmentations`, that module is followed as a seed;
 * without, the answer is undefined. Undefined when one of them declares
 * globals or is a script, which reaches files that do not import it.
 */
export function dependentFiles(
  program: ts.Program,
  seeds: ReadonlySet<string>,
  augmentations: boolean,
): Set<string> | undefined {
  const checker = program.getTypeChecker();
  const importers = new Map<string, Set<string>>();
  const edge = (from: ts.SourceFile, to: ts.SourceFile | undefined) => {
    if (!to || to === from) return;
    const list = importers.get(to.fileName) ?? new Set();
    list.add(from.fileName);
    importers.set(to.fileName, list);
  };
  const moduleSource = (name: ts.StringLiteralLike) =>
    checker.getSymbolAtLocation(name)?.declarations?.find(ts.isSourceFile);
  // program-reader: failed-files (scoped-readers.ts PROGRAM_READERS)
  for (const file of program.getSourceFiles()) {
    const imports =
      (file as ts.SourceFile & { imports?: readonly ts.StringLiteralLike[] })
        .imports ?? [];
    for (const specifier of imports) edge(file, moduleSource(specifier));
    if (ts.isExternalModule(file))
      for (const statement of file.statements)
        if (
          ts.isModuleDeclaration(statement) &&
          ts.isStringLiteral(statement.name)
        )
          edge(file, moduleSource(statement.name));
    for (const reference of file.referencedFiles)
      edge(
        file,
        program.getSourceFile(
          posix.resolve(posix.dirname(file.fileName), reference.fileName),
        ),
      );
  }
  const reached = new Set(seeds);
  const queue = [...seeds];
  while (queue.length) {
    const file = queue.pop()!;
    const source = program.getSourceFile(file);
    const next = [...(importers.get(file) ?? [])];
    if (augmentations && source && declaresGlobalsOtherwise(source))
      return undefined;
    if (source && declaresBeyondItself(source)) {
      const augmented = augmentations
        ? augmentedModules(source, moduleSource)
        : undefined;
      if (!augmented) return undefined;
      next.push(...augmented);
    }
    for (const other of next)
      if (!reached.has(other)) {
        reached.add(other);
        queue.push(other);
      }
  }
  return new Set(
    [...reached]
      .map((file) => fromVirtual(file))
      .filter((path): path is string => path !== undefined),
  );
}

/** A script, or a module that augments another or declares globals. */
function declaresBeyondItself(source: ts.SourceFile): boolean {
  return (
    !ts.isExternalModule(source) ||
    source.statements.some(
      (statement) =>
        ts.isModuleDeclaration(statement) &&
        (ts.isStringLiteral(statement.name) ||
          !!(statement.flags & ts.NodeFlags.GlobalAugmentation)),
    )
  );
}

/**
 * A module whose declarations reach files that do not import it other than
 * by `declaresBeyondItself`: a UMD global (`export as namespace`), seen
 * without an import, or an assignment the compiler's binder made a global
 * (`globalThis.x = …`, `Lib.x = …` with no `Lib` in scope). Only JavaScript
 * has those: in TypeScript an assignment to a property of the global object
 * is checked against its declared type and declares nothing. `source` is
 * bound: by its program's checker, or by its syntactic surface (scoped.ts).
 */
export function declaresGlobalsOtherwise(source: ts.SourceFile): boolean {
  return (
    source.statements.some(ts.isNamespaceExportDeclaration) ||
    !!(source as ts.SourceFile & { jsGlobalAugmentations?: ts.SymbolTable })
      .jsGlobalAugmentations?.size
  );
}

/**
 * The files of the modules a module augments, or undefined when it is a
 * script, declares globals, or augments a module with no source file.
 */
function augmentedModules(
  source: ts.SourceFile,
  moduleSource: (name: ts.StringLiteralLike) => ts.SourceFile | undefined,
): string[] | undefined {
  if (!ts.isExternalModule(source)) return undefined;
  const files: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isModuleDeclaration(statement)) continue;
    if (statement.flags & ts.NodeFlags.GlobalAugmentation) return undefined;
    if (!ts.isStringLiteral(statement.name)) continue;
    const augmented = moduleSource(statement.name);
    if (!augmented) return undefined;
    files.push(augmented.fileName);
  }
  return files;
}
