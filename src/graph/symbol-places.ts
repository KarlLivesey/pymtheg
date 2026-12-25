// SPDX-License-Identifier: MIT
// A symbol's name with the path to it, as its language writes one: the
// modules, packages or files it is in, then its type and its own name.
import type { GraphSymbol } from "./types.js";
import type { SqliteGraphStore } from "./store.js";
import * as graphStore from "./store.js";

/** The parts of a written path or of a recorded identity, without `impl`, a
 * trait-for prefix, generic arguments, receiver punctuation or spaces. */
export function pathParts(value: string): string[] {
  let text = value.trim();
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/<[^<>]*>|\[[^[\]]*\]/g, "");
  }
  return text
    .split("::")
    .flatMap((part) =>
      part
        .replace(/^impl\s+/, "")
        .replace(/^.*\s+for\s+/, "")
        .replace(/[()*&\s]/g, "")
        .split("."),
    )
    .filter(Boolean);
}

export const endsWith = (have: readonly string[], wanted: readonly string[]) =>
  have.length >= wanted.length &&
  wanted.every((part, i) => have[have.length - wanted.length + i] === part);

/** What a path can name a file by: Rust and TypeScript name a folder for its
 * `mod.rs` or index file, and Go names no files. */
function filePaths({ module, file }: GraphSymbol): string[][] {
  const folders = file.split("/");
  const stem = folders.pop()!.replace(/(?:\.d)?\.[^.]+$/, "");
  if (module === "go") return [folders];
  if (module === "typescript") {
    const named = [...folders, ...stem.split(".")];
    return stem === "index" ? [folders, named] : [named];
  }
  // Cargo's source folder is no module, and a package's `-` is a `_` in code.
  const modules = /^(?:mod|lib|main)$/.test(stem)
    ? folders
    : [...folders, stem];
  return [
    modules
      .filter((part) => part !== "src")
      .map((part) => part.replaceAll("-", "_")),
  ];
}

/**
 * Symbols whose place ends with a written path: `http1::Builder`,
 * `conn::http1::Builder::new`, `pkg.Func`, `item.Class.method`. Asked after
 * everything that takes the name as it is recorded.
 */
export function placedSymbols(
  store: SqliteGraphStore,
  input: string,
  limit: number,
  /** Only in this file or folder ("" is every file). */
  under?: string,
): GraphSymbol[] {
  // `pkg/box.Open`, but no `path:line`.
  if (!/^(?:[^:]|::)+$/.test(input) || !/[.:][^/]*$/.test(input)) return [];
  const wanted = pathParts(input.replaceAll("/", "."));
  if (wanted[0] === "crate") wanted.shift();
  if (wanted.length < 2) return [];
  const packages = new Map<string, string | undefined>();
  /** A Go package can have another name than its folder. */
  const packageOf = (file: string) => {
    if (!packages.has(file))
      packages.set(
        file,
        graphStore.findSymbols(store, { file, kind: "package" })[0]?.name,
      );
    return packages.get(file);
  };
  return graphStore
    .namedSymbols(store, wanted.at(-1)!, 10001, under)
    .filter((symbol) => {
      const own = pathParts(symbol.identity);
      if (filePaths(symbol).some((path) => endsWith([...path, ...own], wanted)))
        return true;
      if (symbol.module !== "go" || wanted.length !== own.length + 1)
        return false;
      const name = packageOf(symbol.file);
      return name !== undefined && endsWith([name, ...own], wanted);
    })
    .slice(0, limit + 1);
}
