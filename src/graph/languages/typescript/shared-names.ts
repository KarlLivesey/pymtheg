// SPDX-License-Identifier: MIT
// What a file adds for files that never import it, and which files see it:
// a script's own names, `declare global`, `export as namespace`,
// JavaScript's `globalThis.x = ...`, and the modules a file declares or
// extends. A checker keeps all of it in tables of the whole program, so
// projects that share a program (shared-projects.ts) share it too.
//
// A declaration merges into a symbol of the same name, which another file
// declares and therefore writes; a new name is seen only by files that write
// it. The exceptions are the names the checker looks up by itself.
import ts from "typescript";
import { globalNames } from "./assumption-reach.js";
import { resolvedName } from "./project-view.js";

/**
 * The globals a TypeScript 5.9 checker looks up without a file naming them:
 * for a literal, `await`, `for...of`, `using`, a decorator and the like
 * (every name given to its `getGlobalSymbol`). The libraries write most of
 * them, but which ones depends on `target` and `lib`.
 */
const LOOKED_UP = new Set([
  ...["Array", "AsyncDisposable", "AsyncGenerator", "AsyncIterable"],
  ...["AsyncIterableIterator", "AsyncIterator", "AsyncIteratorObject"],
  ...["ArrayIterator", "Awaited", "BigInt", "Boolean", "CallableFunction"],
  ...["ClassAccessorDecoratorContext", "ClassAccessorDecoratorResult"],
  ...["ClassAccessorDecoratorTarget", "ClassDecoratorContext"],
  ...["ClassFieldDecoratorContext", "ClassGetterDecoratorContext"],
  ...["ClassMethodDecoratorContext", "ClassSetterDecoratorContext"],
  ...["Disposable", "Extract", "Function", "Generator", "IArguments"],
  ...["ImportAttributes", "ImportCallOptions", "ImportMeta", "Iterable"],
  ...["IterableIterator", "Iterator", "IteratorObject"],
  ...["IteratorReturnResult", "IteratorYieldResult", "MapIterator", "NaN"],
  ...["NewableFunction", "NoInfer", "NonNullable", "Number", "Object"],
  ...["Omit", "Promise", "PromiseConstructorLike", "PromiseLike"],
  ...["ReadableStreamAsyncIterator", "ReadonlyArray", "Record", "RegExp"],
  ...["SetIterator", "String", "StringIterator", "Symbol"],
  ...["SymbolConstructor", "TemplateStringsArray", "ThisType"],
  "TypedPropertyDescriptor",
]);

/** What the compiler's parser and binder record on a file. */
type Source = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
  ambientModuleNames?: readonly string[];
  identifiers: ReadonlyMap<string, string>;
  languageVariant: ts.LanguageVariant;
  pragmas?: ReadonlyMap<string, unknown>;
};
const { bindSourceFile } = ts as unknown as {
  bindSourceFile?: (file: ts.SourceFile, options: ts.CompilerOptions) => void;
};
if (!bindSourceFile)
  throw Error("The pinned TypeScript compiler no longer exposes its binder");

/** What one file adds to a program. */
export interface Additions {
  /** The names and modules it declares or extends, each as one key: files
   * with a key in common merge, in the program's file order. */
  readonly keys: ReadonlySet<string>;
  /** The files that can see any of it without importing this one. */
  readonly seenBy: ReadonlySet<ts.SourceFile>;
}

/** What each file of a program adds, but for its default libraries. */
export function additions(
  program: ts.Program,
): ReadonlyMap<ts.SourceFile, Additions> {
  const found = new Map<ts.SourceFile, Additions>();
  for (const file of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(file)) continue;
    const added = additionsOf(program, file as Source);
    if (added) found.set(file, added);
  }
  return found;
}

function additionsOf(program: ts.Program, file: Source): Additions | undefined {
  const options = program.getCompilerOptions();
  bindSourceFile!(file, options);
  const names = new Set<string>();
  const modules: string[] = [];
  for (const name of globalNames(file))
    if (name.startsWith('"')) modules.push(name.slice(1, -1));
    else names.add(name);
  /** The files of the modules it extends, and those modules' names. */
  const extended = new Set<string>();
  const extendedNames: string[] = [];
  for (const name of file.moduleAugmentations ?? []) {
    if (!ts.isStringLiteral(name)) continue;
    const target = resolvedName(program, name);
    if (target !== undefined) extended.add(target);
    // By name too: a module declared under it comes before a resolved file.
    if (!ts.isExternalModuleNameRelative(name.text) || target === undefined)
      extendedNames.push(name.text);
    // What it adds to may be declared in a file the module re-exports.
    const added = (name.parent as unknown as { symbol?: ts.Symbol }).symbol;
    for (const each of added?.exports?.keys() ?? [])
      names.add(ts.unescapeLeadingUnderscores(each));
  }
  if (!names.size && !modules.length && !extended.size && !extendedNames.length)
    return undefined;
  const lookedUp = [...names].some((name) => LOOKED_UP.has(name));
  const jsx = jsxNames(options);
  const sees = (other: Source): boolean =>
    lookedUp ||
    extended.has(other.fileName) ||
    [...names].some((name) => other.identifiers.has(name)) ||
    (other.languageVariant === ts.LanguageVariant.JSX &&
      (!!other.pragmas?.has("jsx") ||
        !!other.pragmas?.has("jsxfrag") ||
        jsx.some((name) => names.has(name)))) ||
    !!other.imports?.some(
      ({ text }) =>
        extendedNames.includes(text) ||
        modules.some((declared) => matches(declared, text)),
    ) ||
    !!other.ambientModuleNames?.some(
      (name) => modules.includes(name) || extendedNames.includes(name),
    );
  return {
    keys: new Set([
      ...names,
      ...modules.map((name) => `"${name}"`),
      ...extendedNames.map((name) => `"${name}"`),
      ...[...extended].map((path) => `file ${path}`),
    ]),
    seenBy: new Set(
      (program.getSourceFiles() as readonly Source[]).filter(
        (other) => other !== file && sees(other),
      ),
    ),
  };
}

/** The names an element in a file is typed by without the file writing them. */
function jsxNames(options: ts.CompilerOptions): string[] {
  const roots = [options.jsxFactory, options.jsxFragmentFactory].flatMap(
    (factory) => (factory ? [factory.split(".")[0]!] : []),
  );
  return ["JSX", options.reactNamespace ?? "React", ...roots];
}

/** Whether a module name matches one declared, with at most one `*`. */
function matches(declared: string, name: string): boolean {
  const star = declared.indexOf("*");
  if (star < 0) return declared === name;
  const [before, after] = [declared.slice(0, star), declared.slice(star + 1)];
  return (
    name.length >= before.length + after.length &&
    name.startsWith(before) &&
    name.endsWith(after)
  );
}
