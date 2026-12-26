// SPDX-License-Identifier: MIT
// What a file adds for files that never import it, and which files see it:
// a script's own names, `declare global`, `export as namespace`,
// JavaScript's `globalThis.x = ...`, and the modules a file declares or
// extends. A checker keeps all of it in tables of the whole program, so
// projects that share a program (shared-projects.ts) share it too.
//
// A declaration merges into a symbol of the same name, which another file
// declares and therefore writes; a new name is seen only by files that write
// it, if only as a string (`globalThis[key]`). The exceptions are the names
// the checker looks up by itself.
import ts from "typescript";
import { globalNames } from "./assumption-reach.js";
import { LIB_ROOT } from "./project-paths.js";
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

/** What each file of a program adds, but for its default libraries. A file with
 * an `earlier` text sees what either of the two writes. */
export function additions(
  program: ts.Program,
  earlier?: ts.SourceFile,
): ReadonlyMap<ts.SourceFile, Additions> {
  const found = new Map<ts.SourceFile, Additions>();
  for (const file of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(file)) continue;
    const added = additionsOf(program, file as Source, earlier as Source);
    if (added) found.set(file, added);
  }
  return found;
}

function additionsOf(
  program: ts.Program,
  file: Source,
  earlier: Source | undefined,
): Additions | undefined {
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
    [...names].some(
      (name) => other.identifiers.has(name) || quoted(other).has(name),
    ) ||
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
      // Of two patterns that a name matches as well (`*.css`, `*.module.css`)
      // the first one loaded is taken.
      ...([...modules, ...extendedNames].some((name) => name.includes("*"))
        ? ["any pattern"]
        : []),
    ]),
    seenBy: new Set(
      (program.getSourceFiles() as readonly Source[]).filter(
        (other) =>
          other !== file &&
          (sees(other) ||
            (other.fileName === earlier?.fileName && sees(earlier))),
      ),
    ),
  };
}

const strings = new WeakMap<ts.SourceFile, ReadonlySet<string>>();
const QUOTED = /(["'`])(?=((?:[^"'`\\\n]|\\[ux])+)\1)/g;
const ESCAPED =
  /\\(?:u([\da-f]{4})|u\{0*([\da-f]{1,5}|10[\da-f]{4})\}|x([\da-f]{2}))/gi;
/**
 * What a file writes between two quotes of one kind: every plain string it
 * holds, so every key it or a file that imports it could read a global by.
 * (Text of a comment can be among it.) The default libraries hold no keys.
 */
function quoted(file: ts.SourceFile): ReadonlySet<string> {
  let known = strings.get(file);
  if (!known) {
    const found = new Set<string>();
    if (!file.fileName.startsWith(`${LIB_ROOT}/`))
      for (const [, , text] of file.text.matchAll(QUOTED))
        found.add(
          text!.replace(ESCAPED, (_, ...code: string[]) =>
            String.fromCodePoint(parseInt(code[0] ?? code[1] ?? code[2]!, 16)),
          ),
        );
    strings.set(file, (known = found));
  }
  return known;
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
