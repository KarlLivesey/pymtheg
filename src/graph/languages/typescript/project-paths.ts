// SPDX-License-Identifier: MIT
import ts from "typescript";
import { message } from "../../indexer-common.js";
import { readOwnFile, type InstallationError } from "../../own-files.js";
import { matchesPattern } from "../../registry.js";
import {
  compilerVersion,
  CONTEXT_PATTERNS,
  statistics,
} from "./module-claims.js";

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
/** What the binder records on a file: the tables a checker merges from. */
type Bound = ts.SourceFile & {
  symbol?: ts.Symbol;
  locals?: ts.SymbolTable;
  jsGlobalAugmentations?: ts.SymbolTable;
};
/**
 * Takes the last checker's symbols off files that later programs use too, so
 * each gets them as the binder left them. When two declarations of a
 * namespace's or an enum's member conflict (`WebAssembly` in both the dom and
 * the webworker libraries), the compiler makes its merged namespace the
 * parent of the file's own member. The next checker would take that for the
 * member's namespace, and it keeps the whole last program alive (C-69,
 * C-40). It is the only object a checker writes on a symbol it did not make
 * (TypeScript 5.9, `mergeSymbolTable`); its other facts are its own, looked
 * up by the symbol's number. The binder's parent of an exported symbol is the
 * symbol that exports it.
 */
export function detachChecker(files: Iterable<ts.SourceFile>): void {
  const pending: { table: ts.SymbolTable; owner?: ts.Symbol }[] = [];
  for (const file of files as Iterable<Bound>) {
    if (file.locals) pending.push({ table: file.locals });
    if (file.symbol?.exports)
      pending.push({ table: file.symbol.exports, owner: file.symbol });
    if (file.jsGlobalAugmentations)
      pending.push({ table: file.jsGlobalAugmentations });
  }
  const seen = new Set<ts.Symbol>();
  for (let next = pending.pop(); next; next = pending.pop())
    for (const symbol of next.table.values()) {
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      const bound = symbol as { parent?: ts.Symbol | undefined };
      if (bound.parent && bound.parent.flags & ts.SymbolFlags.Transient)
        bound.parent = next.owner;
      // Only namespaces' exports hold namespaces, whose members can conflict.
      if (symbol.exports)
        pending.push({ table: symbol.exports, owner: symbol });
    }
}
/** `detachChecker` for the library files, which every program shares. */
export const detachLibraryFiles = (): void =>
  detachChecker(libCache.values());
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
