// SPDX-License-Identifier: MIT
// A symbol's name with the path to it, as its language writes one: the
// modules, packages or files it is in, then its type and its own name.
import type { GraphSymbol } from "./types.js";
import type { SqliteGraphStore } from "./store.js";
import * as graphStore from "./store.js";
import { readToml, table } from "./languages/rust/toml.js";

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
  return [modulesOf(file)];
}

/** Cargo's source folder is no module, and a package's `-` is `_` in code. */
const modulesOf = (file: string) =>
  file
    .replace(/(?:(?:^|\/)(?:mod|lib|main))?\.rs$/, "")
    .split("/")
    .filter((part) => part && part !== "src")
    .map((part) => part.replaceAll("-", "_"));

/** The name code gives a manifest's library. */
function crateName(store: SqliteGraphStore, path: string): string | undefined {
  const [manifest] = graphStore.selectedContexts(store, [path]);
  const value = readToml(manifest?.text ?? "") ?? {};
  const name = table(value.lib)?.name ?? table(value.package)?.name;
  return typeof name === "string" ? name.replaceAll("-", "_") : undefined;
}

/**
 * Symbols whose place ends with a written path: `http1::Builder`,
 * `conn::http1::Builder::new`, `pkg.Func`, `item.Class.method`; after `crate`
 * the path is the whole one from a crate's root. Asked after everything that
 * takes the name as it is recorded.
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
  if (wanted.length < 2) return [];
  const known = new Map<string, string | undefined>();
  const kept = (key: string, read: () => string | undefined) => {
    if (!known.has(key)) known.set(key, read());
    return known.get(key);
  };
  /** The place by its package's own name, which its folder need not have. */
  const packagePath = ({ module, file }: GraphSymbol): string[] => {
    if (module === "go") {
      const name = kept(
        file,
        () => graphStore.findSymbols(store, { file, kind: "package" })[0]?.name,
      );
      return name === undefined ? [] : [name];
    }
    const at = module === "rust" ? `/${file}`.lastIndexOf("/src/") : -1;
    if (at < 0) return [];
    const modules = modulesOf(file.slice(at + 4));
    if (wanted[0] === "crate") return ["crate", ...modules];
    const manifest = file.slice(0, at) + "Cargo.toml";
    const name = kept(manifest, () => crateName(store, manifest));
    return name === undefined ? [] : [name, ...modules];
  };
  const named = graphStore
    .namedSymbols(store, wanted.at(-1)!, 10001, under)
    .map((symbol) => ({ symbol, own: pathParts(symbol.identity) }));
  const found = named.filter(({ symbol, own }) => {
    if (filePaths(symbol).some((path) => endsWith([...path, ...own], wanted)))
      return true;
    const place = packagePath(symbol);
    return !!place.length && endsWith([...place, ...own], wanted);
  });
  // `config::Format` can also mean a `config::format::Format` that `config`
  // brings with a `pub use`: then the path alone does not choose.
  const below = ({ symbol, own }: (typeof named)[number]) => {
    const modules = wanted.slice(0, -own.length);
    const [path] = filePaths(symbol);
    return (
      symbol.module === "rust" &&
      modules.length > 0 &&
      endsWith(wanted, own) &&
      path!.some((_, end) => endsWith(path!.slice(0, end), modules))
    );
  };
  return [
    ...found,
    ...(found.length
      ? named.filter((each) => !found.includes(each) && below(each))
      : []),
  ]
    .map(({ symbol }) => symbol)
    .slice(0, limit + 1);
}
