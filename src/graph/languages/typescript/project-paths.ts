// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import ts from "typescript";
import { matchesPattern } from "../../registry.js";
import { CONTEXT_PATTERNS } from "./module-claims.js";

export const LIB_ROOT = "/__pymtheg_typescript_lib__";
const libDirectory = dirname(
  createRequire(import.meta.url).resolve("typescript"),
);
// Library declarations are package assets of the pinned compiler, never project files.
const libCache = new Map<string, ts.SourceFile | null>();
export function libFile(path: string): ts.SourceFile | undefined {
  const name = path.slice(LIB_ROOT.length + 1);
  if (!/^lib\.[\w.]+\.d\.ts$|^lib\.d\.ts$/.test(name)) return undefined;
  if (!libCache.has(name)) {
    let text: string | undefined;
    try {
      text = readFileSync(`${libDirectory}/${name}`, "utf8");
    } catch {
      text = undefined;
    }
    libCache.set(
      name,
      text === undefined
        ? null
        : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true),
    );
  }
  return libCache.get(name) ?? undefined;
}
/**
 * C-40: forgets the parsed library files. Programs share them, and a
 * checker can record its own facts on their symbols, so the cache can keep
 * the last program and its checker alive after an analysis: on
 * microsoft/TypeScript the 27,000-file program, 2.7 GB of a 4.2 GB heap,
 * held through every later write and resolution. Called when an analysis
 * returns, unless its session keeps them (`keptLibraryFiles`); the next
 * one parses them again.
 */
export function releaseLibraryFiles(): void {
  libCache.clear();
  libraryKey = undefined;
  keptHandle = undefined;
}
/** The key of the programs the cached library files were parsed for. */
let libraryKey: string | undefined;
/**
 * Before a program is built (C-69): forgets the parsed library files unless
 * the last program was built under the same `key`. Programs of one key have
 * the same compiler options, so each checker merges the same library
 * declarations and replaces the facts the previous one recorded on them:
 * at most the previous program stays reachable while this one is built.
 * The small inferred programs share a key, and so do a session's runs over
 * the same project: parsing the library files for each of thousands of them,
 * or for each edit's sync, would cost most of their analysis.
 */
export function libraryFilesFor(key: string | undefined): void {
  if (key === undefined || key !== libraryKey) {
    libCache.clear();
    keptHandle = undefined;
  }
  libraryKey = key;
}
/** The value a session keeps the cached library files with, if one does. */
let keptHandle: { [Symbol.dispose](): void } | undefined;
/**
 * The cached library files as a value a session keeps between its runs. The
 * session disposes it once it no longer keeps it (the session is dropped, a
 * run does not complete or does not keep it again), and that forgets them
 * unless they were parsed again since. Undefined, and the files forgotten,
 * when a checker attached its own symbols to them (`checkerAttached`).
 */
export function keptLibraryFiles(): { [Symbol.dispose](): void } | undefined {
  if (!libCache.size || checkerAttached()) {
    releaseLibraryFiles();
    return undefined;
  }
  const handle = keptHandle ?? {
    [Symbol.dispose]: () => {
      if (keptHandle === handle) releaseLibraryFiles();
    },
  };
  keptHandle = handle;
  return handle;
}
/**
 * Whether a library symbol's parent is a symbol a checker made. When two
 * declarations of a namespace's member conflict (`WebAssembly` in both the
 * dom and the webworker libraries), the compiler makes the merged namespace
 * the parent of the library's own member, and through the merged symbol's
 * type the library file holds that checker and its whole program.
 */
function checkerAttached(): boolean {
  const pending: ts.SymbolTable[] = [];
  for (const file of libCache.values()) {
    const locals = (file as { locals?: ts.SymbolTable } | null)?.locals;
    if (locals) pending.push(locals);
  }
  const seen = new Set<ts.Symbol>();
  for (let table = pending.pop(); table; table = pending.pop())
    for (const symbol of table.values()) {
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      const parent = (symbol as { parent?: ts.Symbol }).parent;
      if (parent && parent.flags & ts.SymbolFlags.Transient) return true;
      if (symbol.exports) pending.push(symbol.exports);
      if (symbol.members) pending.push(symbol.members);
    }
  return false;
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
