// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import ts from "typescript";
import { matchesPattern } from "../../index.js";
import { denoConfigPatterns, importMapNames } from "./deno.js";
import { entryBuildContext } from "./entry-build.js";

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
 * C-40: forgets the parsed library files. Programs share them, and each
 * checker records its own facts on their symbols, so the cache keeps the
 * last program and its checker alive after an analysis: on
 * microsoft/TypeScript the 27,000-file program, 2.7 GB of a 4.2 GB heap,
 * held through every later write and resolution. Called when an analysis
 * returns; the next one parses them again.
 */
export function releaseLibraryFiles(): void {
  libCache.clear();
  libraryKey = undefined;
}
/** The key of the programs the cached library files were parsed for. */
let libraryKey: string | undefined;
/**
 * Before a program is built (C-69): forgets the parsed library files unless
 * the last program was built under the same `key`. Programs of one key have
 * the same compiler options, so each checker merges the same library
 * declarations and replaces the facts the previous one recorded on them:
 * at most the previous program stays reachable while this one is built.
 * Only the small inferred programs share a key; parsing the library files
 * for each of thousands of them would cost most of their analysis.
 */
export function libraryFilesFor(key: string | undefined): void {
  if (key === undefined || key !== libraryKey) libCache.clear();
  libraryKey = key;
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

/** Context patterns; also used to tell a missing base from an uncaptured one. */
export const CONTEXT_PATTERNS = [
  "*tsconfig*.json",
  "*jsconfig*.json",
  // Shared configs that other configs extend by package name (C-39):
  // `astro/tsconfigs/strict`, `@turbo/tsconfig/library.json`,
  // `@repo/typescript-config/nextjs.json`.
  "**/*tsconfig*/*.json",
  "**/typescript-config/*.json",
  "package.json",
  "pnpm-workspace.yaml",
  ...entryBuildContext,
  ...denoConfigPatterns,
  ...importMapNames,
] as const;
export const isContextPath = (path: string) =>
  CONTEXT_PATTERNS.some((pattern) => matchesPattern(path, pattern));
/** Directory depth: the project root is 0, `a` is 1, `a/b` is 2. */
export const depthOf = (directory: string) =>
  directory === "." ? 0 : directory.split("/").length;
export const underDirectory = (path: string, directory: string) =>
  directory === "." || path.startsWith(directory + "/");
export const hasNodeModulesSegment = (path: string) =>
  path.split("/").includes("node_modules");
