// SPDX-License-Identifier: MIT
// The global values a type package brings into a program, read from its
// declaration files before there is a program.
import ts from "typescript";
import type { NodeTypesHost, ReadParse } from "./node-type-globals.js";
import { libText } from "./project-paths.js";

/** A global value (variable, function, class or enum). Types and namespaces
 * are left out: those are made to merge. */
interface GlobalValue {
  /** The packages that declare it. */
  packages: Set<string>;
  /** One of them with a word that allows no second declaration: `let`,
   * `const`, `class` or `enum`, unlike `var` and `function`. */
  once: boolean;
}
export type GlobalValues = ReadonlyMap<string, GlobalValue>;
type Declared = readonly [name: string, once: boolean];

/** The package an installed file lies in, by its name: two versions of one
 * package are the same one here. */
const packageOf = (path: string) =>
  /^(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1] ?? path;

const DECLARATIONS = /\.d\.(?:[cm]?ts|[^/]+\.ts)$/;

/** Told without a parse, as for most files of a package: a module, which has
 * no global of its own, and no word of a block that adds one. */
const declaresNothingGlobal = (text: string) =>
  /^(?:import|export)\b/m.test(text) &&
  !/\bglobal\b|\bmodule\s*["']/.test(text);

const isGlobalBlock = (statement: ts.Statement) =>
  (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0;

/** The values declared in these statements, all of one global scope. */
function* valuesIn(statements: readonly ts.Statement[]): Iterable<Declared> {
  for (const statement of statements)
    if (ts.isVariableStatement(statement)) {
      const once =
        (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0;
      for (const { name } of statement.declarationList.declarations)
        if (ts.isIdentifier(name)) yield [name.text, once];
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    )
      yield [statement.name.text, !ts.isFunctionDeclaration(statement)];
}

/** The values of every `declare global`, also inside `declare module "x"`. */
function* augmentedIn(statements: readonly ts.Statement[]): Iterable<Declared> {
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
  parse: ReadParse,
) {
  const modules = ts.createModuleResolutionCache("/", (name) => name, options);
  interface FileFacts {
    values: readonly Declared[];
    next: readonly string[];
  }
  const files = new Map<string, FileFacts | undefined>();
  function factsOf(path: string): FileFacts | undefined {
    if (files.has(path)) return files.get(path);
    const text = host.readFile(path);
    const values = text === undefined ? undefined : valuesOf(path, text);
    let facts: FileFacts | undefined;
    if (text !== undefined && values) {
      const names = ts.preProcessFile(text, true, false);
      facts = {
        values,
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
  /** The global values one file declares. */
  function valuesOf(
    path: string,
    text: string,
  ): readonly Declared[] | undefined {
    if (declaresNothingGlobal(text)) return [];
    const source = parse(path);
    return (
      source && [
        ...(ts.isExternalModule(source) ? [] : valuesIn(source.statements)),
        ...augmentedIn(source.statements),
      ]
    );
  }
  const packages = new Map<string, GlobalValues | undefined>();
  return (entry: string): GlobalValues | undefined => {
    if (!packages.has(entry)) packages.set(entry, valuesFrom(entry));
    return packages.get(entry);
  };
  function valuesFrom(entry: string): GlobalValues | undefined {
    const values = new Map<string, GlobalValue>();
    const seen = new Set([entry]);
    for (const path of seen) {
      const facts = factsOf(path);
      if (!facts) return undefined;
      for (const [name, once] of facts.values) {
        const value = values.get(name) ?? { packages: new Set(), once: false };
        value.packages.add(packageOf(path));
        value.once ||= once;
        values.set(name, value);
      }
      for (const next of facts.next) seen.add(next);
    }
    return values;
  }
}

/** The names of the global values in the compiler's own library. */
export function libraryValues(
  options: ts.CompilerOptions,
): ReadonlySet<string> {
  const names = new Set<string>();
  const seen = new Set([ts.getDefaultLibFileName(options)]);
  for (const file of seen) {
    const text = libText(file) ?? "";
    for (const { fileName } of ts.preProcessFile(text).libReferenceDirectives)
      seen.add(`lib.${fileName.toLowerCase()}.d.ts`);
    // These files are written by a generator, one declaration a line.
    for (const [, name] of text.matchAll(
      /^declare (?:var|let|const|function|class) (\w+)/gm,
    ))
      names.add(name!);
  }
  return names;
}

/** Whether a package replaces a value of the library, and does not merely
 * declare it again as a program may. */
export const replacesLibrary = (
  values: GlobalValues,
  library: ReadonlySet<string>,
): boolean => [...values].some(([name, { once }]) => once && library.has(name));

/** Whether both declare one global, and neither merely brings along the
 * package the other has it from. */
export function clash(one: GlobalValues, other: GlobalValues): boolean {
  const covers = (all: ReadonlySet<string>, some: ReadonlySet<string>) =>
    [...some].every((name) => all.has(name));
  for (const [name, { packages }] of one) {
    const others = other.get(name)?.packages;
    if (others && !covers(packages, others) && !covers(others, packages))
      return true;
  }
  return false;
}
