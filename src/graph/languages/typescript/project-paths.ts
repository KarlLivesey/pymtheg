// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import ts from "typescript";
import { message } from "../../indexer-common.js";
import { matchesPattern } from "../../registry.js";
import { CONTEXT_PATTERNS, statistics } from "./module-claims.js";

export const LIB_ROOT = "/__pymtheg_typescript_lib__";
const libDirectory = dirname(
  createRequire(import.meta.url).resolve("typescript"),
);
// Library declarations are package assets of the pinned compiler, never project files.
const libCache = new Map<string, ts.SourceFile>();
/** A library file that a compiler asked for and that could not be read. */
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
 * One that is not there is noted: the compiler goes on without it, and says
 * so nowhere.
 */
export function libFile(path: string): ts.SourceFile | undefined {
  const name = path.slice(LIB_ROOT.length + 1);
  if (!/^lib\.[\w.]+\.d\.ts$|^lib\.d\.ts$/.test(name)) return undefined;
  const known = libCache.get(name);
  if (known) return known;
  const file = `${libDirectory}/${name}`;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    noteMissingLibrary({ file, reason: message(error) });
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
/**
 * Takes the last checker's symbols off the library files, which would
 * otherwise keep its whole program alive while the next one is built (C-69)
 * and after the analysis (C-40). When two declarations of a namespace's
 * member conflict (`WebAssembly` in both the dom and the webworker
 * libraries), the compiler makes its merged namespace the parent of the
 * library's own member. That is the only object a checker writes on a symbol
 * it did not make (TypeScript 5.9, `mergeSymbolTable`); its other facts are
 * its own, looked up by the symbol's number. The binder's parent of an
 * exported symbol is the symbol that exports it.
 */
export function detachLibraryFiles(): void {
  const pending: { table: ts.SymbolTable; owner?: ts.Symbol }[] = [];
  for (const file of libCache.values()) {
    const locals = (file as { locals?: ts.SymbolTable }).locals;
    if (locals) pending.push({ table: locals });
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
