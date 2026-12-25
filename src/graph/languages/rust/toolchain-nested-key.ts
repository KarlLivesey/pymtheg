// SPDX-License-Identifier: MIT
/**
 * What a package below the root reads of the checkout beside its own folder,
 * as its key sees it: the Rust and Cargo files of the packages it names by
 * path, and of the other files those that code there names. A page of
 * documentation or a log is no input of a build.
 */
import { readdirSync, statSync } from "node:fs";
import { basename, extname, join, posix } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import type { NestedFolder } from "./toolchain-cache.js";
import { skipped } from "./toolchain-run-folder.js";

const inside = (path: string, dir: string) =>
  dir === "" || path === dir || path.startsWith(`${dir}/`);
const folderOf = (path: string) => posix.dirname(path).replace(/^\.$/, "");

/** The paths that code writes, and the endings that a build script asks for. */
function namedPaths(files: NestedFolder["files"]) {
  const packages = new Set(
    files
      .filter(({ path }) => basename(path) === "Cargo.toml")
      .map(({ path }) => folderOf(path)),
  );
  const packageOf = (path: string) => {
    let at = folderOf(path);
    while (at && !packages.has(at)) at = folderOf(at);
    return at;
  };
  const paths = new Set<string>();
  const endings = new Set<string>();
  for (const { path, text } of files) {
    if (!path.endsWith(".rs")) continue;
    const home = packageOf(path);
    // What such a file says is the value of a text, never a name.
    const code = text.replace(/\binclude_(?:str|bytes)!\s*\([^()]*\)/g, "");
    const script = basename(path) === "build.rs";
    for (const [, literal] of code.matchAll(/"([^"\\\n]{1,300})"/g)) {
      if (!/^[\w.$/*{}@+-]+$/.test(literal!)) continue;
      if (script) endings.add(literal!.replace(/^\*?\./, ""));
      const written = literal!
        .replace(/^\$?\{?CARGO_MANIFEST_DIR\}?/, "")
        .replace(/^\/+/, "")
        .replace(/(?:^|\/)[^/]*[*{].*$/, "");
      if (!written) continue;
      for (const from of [folderOf(path), home, ""]) {
        const named = posix.join(from, written).replace(/\/$/, "");
        // A package's whole folder says nothing about a file in it.
        if (named !== "." && !named.startsWith("..") && !inside(home, named))
          paths.add(named);
      }
    }
  }
  return { paths, endings };
}

/** Says for the runs of one pass what a folder of the checkout holds. */
export function openListing(
  root: string,
  files: NestedFolder["files"],
  /** Folders with only tests, benches and examples: no dependency has them. */
  dev: readonly string[],
): NestedFolder["listing"] {
  let named: ReturnType<typeof namedPaths> | undefined;
  let others: { path: string; state: string }[] | undefined;
  const isNamed = (path: string) => {
    named ??= namedPaths(files);
    for (let at = path; at; at = folderOf(at))
      if (named.paths.has(at)) return true;
    const ending = extname(path).slice(1);
    return ending !== "" && named.endings.has(ending);
  };
  /** The files that no index captures and some code names. */
  const read = () => {
    if (others) return others;
    others = [];
    const captured = new Set(files.map(({ path }) => path));
    const walk = (dir: string, rel: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        const at = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skipped(at, entry.name, rel === "")) walk(at, path);
        } else if (!captured.has(path) && isNamed(path)) {
          const info = statSync(at, { throwIfNoEntry: false });
          others!.push({ path, state: `${info?.size} ${info?.mtimeMs}` });
        }
      }
    };
    walk(root, "");
    return others;
  };
  return (folder, without) => {
    const counts = (path: string) =>
      inside(path, folder) && !without.some((dir) => inside(path, dir));
    return hashParts(
      ...files
        .filter(
          ({ path }) =>
            counts(path) &&
            (!dev.some((dir) => inside(path, dir)) || isNamed(path)),
        )
        .map(({ path, text }) => `${path}\0${hashParts(text)}`)
        .sort(),
      ...read()
        .filter(({ path }) => counts(path))
        .map(({ path, state }) => `${path}\0${state}`)
        .sort(),
    );
  };
}

/** What a run changed in the copy: every file by its size and last change. */
export function copyState(folder: string, but: string): string {
  const all: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (at !== but) {
        const info = statSync(at, { throwIfNoEntry: false });
        all.push(`${at}\0${info?.size}\0${info?.ctimeMs}`);
      }
    }
  };
  walk(folder);
  return hashParts(...all.sort());
}
