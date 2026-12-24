// SPDX-License-Identifier: MIT
// The files no config includes, split the way an editor's inferred projects
// are: by nearest package manifest directory, then by import closure. One
// program per part, so a program's memory scales with its part, never with
// every loose file of the checkout.
import { posix } from "node:path";
import ts from "typescript";
import type { SnapshotAccess } from "./project-files.js";
import { fromVirtual, toVirtual } from "./project-paths.js";

/**
 * The connected components of `paths` (sorted), each in path order, ordered
 * by first path. Two files are connected when they share the nearest
 * package manifest directory and one imports or references the other (in
 * either direction). Imports are read with the compiler's import scanner
 * from the compiler text and resolved with the inferred options over the
 * snapshot. An import this misses only costs a second load: a program
 * still loads its roots' whole import closure.
 */
/** What a file imports and references, as the compiler's scanner reads it. */
export interface ImportScan {
  imports: string[];
  references: string[];
  /** The type packages it names (`/// <reference types>`). */
  types: string[];
}
/** The compiler's import scan of a file's compiler text. */
export function scanImports(text: string): ImportScan {
  const scanned = ts.preProcessFile(text, true, true);
  return {
    imports: scanned.importedFiles.map((item) => item.fileName),
    references: scanned.referencedFiles.map((item) => item.fileName),
    types: scanned.typeReferenceDirectives.map((item) => item.fileName),
  };
}

export function inferredComponents(
  paths: readonly string[],
  packageDirectories: readonly string[],
  /** A file's scan (`scanImports` of its compiler text), if it has text. */
  scanOf: (path: string) => ImportScan | undefined,
  options: ts.CompilerOptions,
  access: Pick<
    SnapshotAccess,
    "fileExists" | "readFile" | "directoryExists" | "real"
  >,
): { directory: string; paths: string[] }[] {
  const manifests = new Set(packageDirectories);
  const packageOf = (path: string) => {
    for (let directory = posix.dirname(path); ; ) {
      if (directory === "." || manifests.has(directory)) return directory;
      directory = posix.dirname(directory);
    }
  };
  const index = new Map(paths.map((path, at) => [path, at]));
  const buckets = paths.map(packageOf);
  const parent = paths.map((_, at) => at);
  const find = (at: number): number => {
    while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
    return at;
  };
  const join = (from: number, path: string | undefined) => {
    const to = path === undefined ? undefined : index.get(path);
    if (to === undefined || buckets[to] !== buckets[from]) return;
    const [a, b] = [find(from), find(to)];
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  };
  const host: ts.ModuleResolutionHost = {
    fileExists: access.fileExists,
    readFile: access.readFile,
    directoryExists: access.directoryExists,
    realpath: access.real,
    getCurrentDirectory: () => "/",
    useCaseSensitiveFileNames: true,
  };
  const cache = ts.createModuleResolutionCache("/", (name) => name, options);
  paths.forEach((path, at) => {
    const scanned = scanOf(path);
    if (scanned === undefined) return;
    const from = toVirtual(path);
    for (const imported of scanned.imports) {
      const resolved = ts.resolveModuleName(
        imported,
        from,
        options,
        host,
        cache,
      ).resolvedModule?.resolvedFileName;
      join(at, resolved && fromVirtual(access.real(resolved)));
    }
    for (const reference of scanned.references) {
      const target = posix.join(posix.dirname(path), reference);
      for (const candidate of [target, `${target}.ts`, `${target}.d.ts`])
        if (index.has(candidate)) {
          join(at, candidate);
          break;
        }
    }
  });
  const components = new Map<number, string[]>();
  paths.forEach((path, at) => {
    const root = find(at);
    const component = components.get(root) ?? [];
    component.push(path);
    components.set(root, component);
  });
  // Roots are the smallest index of their component: insertion order is
  // already first-path order.
  return [...components].map(([root, paths]) => ({
    directory: buckets[root]!,
    paths,
  }));
}
