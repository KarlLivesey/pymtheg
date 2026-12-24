// SPDX-License-Identifier: MIT
// The global values a type package brings into a program, read from its
// declaration files before there is a program.
import ts from "typescript";
import type { NodeTypesHost } from "./node-type-globals.js";
import { parseWithinLimit } from "./nesting-limit.js";
import { LIB_ROOT, libFile } from "./project-paths.js";

/** Each global value (variable, function, class or enum) with the files that
 * declare it. Types and namespaces are left out: those are made to merge. */
export type GlobalValues = ReadonlyMap<string, ReadonlySet<string>>;

const DECLARATIONS = /\.d\.(?:[cm]?ts|[^/]+\.ts)$/;

const isGlobalBlock = (statement: ts.Statement) =>
  (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0;

/** The values declared in these statements, all of one global scope. */
function* valuesIn(statements: readonly ts.Statement[]): Iterable<string> {
  for (const statement of statements)
    if (ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations)
        if (ts.isIdentifier(name)) yield name.text;
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    )
      yield statement.name.text;
}

/** The values of every `declare global`, also inside `declare module "x"`. */
function* augmentedIn(statements: readonly ts.Statement[]): Iterable<string> {
  for (const statement of statements) {
    if (
      !ts.isModuleDeclaration(statement) ||
      !statement.body ||
      !ts.isModuleBlock(statement.body)
    )
      continue;
    const inside = statement.body.statements;
    if (isGlobalBlock(statement)) yield* valuesIn(inside);
    else if (ts.isStringLiteral(statement.name)) yield* augmentedIn(inside);
  }
}

/** Reads packages by their entry file, each once; undefined if a file of one
 * cannot be read, as it may then declare anything. */
export function globalValueReader(
  host: NodeTypesHost,
  options: ts.CompilerOptions,
) {
  const modules = ts.createModuleResolutionCache("/", (name) => name, options);
  interface FileFacts {
    values: readonly string[];
    next: readonly string[];
  }
  const files = new Map<string, FileFacts | undefined>();
  function factsOf(path: string): FileFacts | undefined {
    if (files.has(path)) return files.get(path);
    const text = host.readFile(path);
    const parsed =
      text === undefined
        ? undefined
        : parseWithinLimit(path, text, ts.ScriptTarget.Latest);
    let facts: FileFacts | undefined;
    if (text !== undefined && parsed && !("failure" in parsed)) {
      const { source } = parsed;
      const names = ts.preProcessFile(text, true, false);
      facts = {
        values: [
          ...(ts.isExternalModule(source) ? [] : valuesIn(source.statements)),
          ...augmentedIn(source.statements),
        ],
        next: [
          ...names.referencedFiles.map(({ fileName }) =>
            ts.resolveTripleslashReference(fileName, path),
          ),
          ...names.typeReferenceDirectives.map(
            ({ fileName }) =>
              ts.resolveTypeReferenceDirective(fileName, path, options, host)
                .resolvedTypeReferenceDirective?.resolvedFileName,
          ),
          ...names.importedFiles.map(
            ({ fileName }) =>
              ts.resolveModuleName(fileName, path, options, host, modules)
                .resolvedModule?.resolvedFileName,
          ),
        ].filter(
          (next) => next !== undefined && DECLARATIONS.test(next),
        ) as string[],
      };
    }
    files.set(path, facts);
    return facts;
  }
  return (entry: string): GlobalValues | undefined => {
    const values = new Map<string, Set<string>>();
    const seen = new Set([entry]);
    for (const path of seen) {
      const facts = factsOf(path);
      if (!facts) return undefined;
      for (const name of facts.values)
        values.set(name, (values.get(name) ?? new Set()).add(path));
      for (const next of facts.next) seen.add(next);
    }
    return values;
  };
}

/** The global values of the compiler's own library for these options. */
export function libraryValues(options: ts.CompilerOptions): GlobalValues {
  const values = new Map<string, Set<string>>();
  const seen = new Set([ts.getDefaultLibFileName(options)]);
  for (const file of seen) {
    const text = libFile(`${LIB_ROOT}/${file}`)?.text ?? "";
    for (const { fileName } of ts.preProcessFile(text).libReferenceDirectives)
      seen.add(`lib.${fileName.toLowerCase()}.d.ts`);
    // These files are written by a generator, one declaration a line.
    for (const [, name] of text.matchAll(
      /^declare (?:var|let|const|function|class) (\w+)/gm,
    ))
      values.set(name!, (values.get(name!) ?? new Set()).add(file));
  }
  return values;
}

/** Whether both declare one global, and neither merely includes the other's
 * declaration of it. */
export function clash(one: GlobalValues, other: GlobalValues): boolean {
  const covers = (all: ReadonlySet<string>, some: ReadonlySet<string>) =>
    [...some].every((file) => all.has(file));
  for (const [name, files] of one) {
    const others = other.get(name);
    if (others && !covers(files, others) && !covers(others, files)) return true;
  }
  return false;
}
