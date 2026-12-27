// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { message } from "../../indexer-common.js";
import { readOwnFile, type InstallationError } from "../../own-files.js";
import { matchesPattern } from "../../registry.js";
import {
  compilerVersion,
  CONTEXT_PATTERNS,
  statistics,
} from "./module-claims.js";

/** A source's or an output's; what is caught is its module format. */
export const extension = /(?:\.d)?\.([cm]?)[jt]sx?$/;
/**
 * The paths of a package's file by which its output and its source are one:
 * the whole one, and the one below its first folder, without the extension.
 * `dist/query/index.d.mts` and `src/query/index.ts` share one, as do
 * `dist/src/index.js` and `src/index.ts`, `index.js` and `index.ts`.
 */
export function pathsWithin(root: string, file: string): string[] {
  const path = posix.relative(root, file).replace(extension, "");
  return [path, path.slice(path.indexOf("/") + 1)];
}

export const LIB_ROOT = "/__pymtheg_typescript_lib__";
// Library declarations are package assets of the pinned compiler, never project files.
const libCache = new Map<string, ts.SourceFile>();
/** A library file that a compiler asked for and that is not there, or not
 * whole. */
export interface MissingLibrary {
  readonly file: string;
  readonly reason: string;
}
let missing: MissingLibrary | undefined;
/** The first one since the library files were let go. A compiler asks only for
 * those of its own version, so the installation is damaged. */
export const missingLibrary = () => missing;
export const noteMissingLibrary = (library: MissingLibrary | undefined) => {
  missing ??= library;
};
/**
 * A library file's parse, made once and shared by every program of the
 * process, whatever its options: the parse asks for the latest target, and
 * the compiler binds a declaration file the same way under every option.
 * One that is not there or not whole is noted: the compiler goes on without
 * it, and says so nowhere.
 */
export function libFile(path: string): ts.SourceFile | undefined {
  const name = path.slice(LIB_ROOT.length + 1);
  if (!/^lib\.[\w.]+\.d\.ts$|^lib\.d\.ts$/.test(name)) return undefined;
  const known = libCache.get(name);
  if (known) return known;
  const file = `node_modules/typescript@${compilerVersion}/lib/${name}`;
  let text: string;
  try {
    text = readOwnFile("typescript", file).toString("utf8");
  } catch (error) {
    const { file, cause } = error as InstallationError;
    noteMissingLibrary({ file, reason: message(cause) });
    return undefined;
  }
  statistics.libraryParses++;
  const parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  libCache.set(name, parsed);
  return parsed;
}
/**
 * C-40: forgets the parsed library files, when an analysis returns whose
 * session does not keep them (`keptLibraryFiles`).
 */
export function releaseLibraryFiles(): void {
  libCache.clear();
  missing = undefined;
  keptHandle = undefined;
}
/** What the binder records on a node, and on a file. */
type Bound = ts.Node & { symbol?: ts.Symbol; locals?: ts.SymbolTable };
type BoundFile = ts.SourceFile & {
  symbol?: ts.Symbol & { globalExports?: ts.SymbolTable };
  jsGlobalAugmentations?: ts.SymbolTable;
};
/** Symbols and what the binder made the parent of each. */
interface Owned {
  readonly names: ts.SymbolTable;
  readonly owner: ts.Symbol | undefined;
}
/** What each file's symbols belong to (`ownedIn`), found once it is bound. */
const owned = new WeakMap<ts.SourceFile, readonly Owned[]>();
/**
 * Every symbol of a bound file that a checker can give another parent, by its
 * own. First what a container exports: a module, namespace, enum, class, or
 * what a JavaScript file assigns members to. Each container is the symbol of
 * a node, or is in the names of a node or of another container, however deep,
 * and whether or not the file or module exports it. Then what goes into the
 * global names, which are what the checker's `globalThis` exports.
 */
function ownedIn(file: ts.SourceFile): readonly Owned[] {
  const known = owned.get(file);
  if (known) return known;
  const containers = new Set<ts.Symbol>();
  const add = (symbol: ts.Symbol | undefined) => {
    if (!symbol?.exports || containers.has(symbol)) return;
    containers.add(symbol);
    symbol.exports.forEach(add);
  };
  const visit = (node: Bound) => {
    add(node.symbol);
    node.locals?.forEach(add);
    // No statement or expression is inside these, so no container.
    if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node))
      ts.forEachChild(node, visit);
  };
  visit(file);
  const { symbol, jsGlobalAugmentations } = file as BoundFile;
  jsGlobalAugmentations?.forEach(add);
  const all: Owned[] = [...containers].map((owner) => ({
    names: owner.exports!,
    owner,
  }));
  for (const [names, owner] of [
    [(file as Bound).locals, undefined],
    [jsGlobalAugmentations, undefined],
    [symbol?.globalExports, symbol],
  ] as const)
    if (names) all.push({ names, owner });
  owned.set(file, all);
  return all;
}
/**
 * Takes the last checker's symbols off files that later programs use too, so
 * each gets them as the binder left them. When two declarations of a
 * namespace's or an enum's member conflict (`WebAssembly` in both the dom and
 * the webworker libraries), the compiler makes its merged namespace the
 * parent of the file's own member. The next checker would take that for the
 * member's namespace, and it keeps the whole last program alive (C-69,
 * C-40). It is the only object a checker writes on a symbol it did not make,
 * and only on what a container or its `globalThis` exports (TypeScript 5.9,
 * the one call of `mergeSymbolTable` with a parent); its other facts are its
 * own, looked up by the symbol's number.
 */
export function detachChecker(files: Iterable<ts.SourceFile>): void {
  for (const file of files) {
    // A program that was only built has not bound its files.
    if (!(file as Bound).locals) continue;
    for (const { names, owner } of ownedIn(file))
      names.forEach((symbol) => {
        const bound = symbol as { parent?: ts.Symbol | undefined };
        if (bound.parent && bound.parent.flags & ts.SymbolFlags.Transient)
          bound.parent = owner;
      });
  }
}
/** `detachChecker` for the library files, which every program shares. */
export const detachLibraryFiles = (): void => detachChecker(libCache.values());
/** The value a session keeps the cached library files with, if one does. */
let keptHandle: { [Symbol.dispose](): void } | undefined;
/**
 * The cached library files as a value a session keeps between its runs. The
 * session disposes it once it no longer keeps it (the session is dropped, a
 * run does not complete or does not keep it again), and that forgets them
 * unless they were parsed again since.
 */
export function keptLibraryFiles(): { [Symbol.dispose](): void } | undefined {
  if (!libCache.size) return undefined;
  detachLibraryFiles();
  const handle = keptHandle ?? {
    [Symbol.dispose]: () => {
      if (keptHandle === handle) releaseLibraryFiles();
    },
  };
  keptHandle = handle;
  return handle;
}

export const toVirtual = (path: string) => "/" + path;
export const fromVirtual = (path: string): string | undefined =>
  path.startsWith(LIB_ROOT + "/") || !path.startsWith("/")
    ? undefined
    : path.slice(1);

export const relativeSpecifier = (value: string) => /^\.\.?(\/|$)/.test(value);

export const matchesPathAlias = (text: string, patterns: readonly string[]) =>
  patterns.some((pattern) => {
    const star = pattern.indexOf("*");
    return star < 0
      ? pattern === text
      : text.length >= pattern.length - 1 &&
          text.startsWith(pattern.slice(0, star)) &&
          text.endsWith(pattern.slice(star + 1));
  });

/** 1234567 -> "1,234,567". */
export const grouped = (value: number) =>
  String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export { CONTEXT_PATTERNS };
export const isContextPath = (path: string) =>
  CONTEXT_PATTERNS.some((pattern) => matchesPattern(path, pattern));
/** Directory depth: the project root is 0, `a` is 1, `a/b` is 2. */
export const depthOf = (directory: string) =>
  directory === "." ? 0 : directory.split("/").length;
export const underDirectory = (path: string, directory: string) =>
  directory === "." || path.startsWith(directory + "/");
export const hasNodeModulesSegment = (path: string) =>
  path.split("/").includes("node_modules");
