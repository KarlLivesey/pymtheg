// SPDX-License-Identifier: MIT
// A dependency package's name, from its own source: the package clause of
// the module's files in Go's module cache. A module is read only when the
// go command's record of its zip hash (`<version>.ziphash`) equals the go.sum
// entry, so the text is the version go.sum pins. Nothing is fetched here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, posix } from "node:path";
import type { ContextFile } from "../../types.js";
import {
  fileFacts,
  fileConstraint,
  type Formula,
  satisfiableOrdinary,
} from "./constraints.js";

/** Why a module's source is not read; of one not downloaded, the path in the
 * module cache that was looked for. */
export type SourceMissing =
  | { missing: "not-downloaded"; lookedFor: string }
  | { missing: "unreadable" };
/** The package's name; or why it is not known from the module's source. */
export type PackageName = { name: string } | SourceMissing;

/** The module cache directory the go command uses, from the environment. */
export function goModCache(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (isAbsolute(env.GOMODCACHE ?? "")) return env.GOMODCACHE;
  const gopath = (env.GOPATH ?? "").split(delimiter).find(isAbsolute);
  if (gopath) return join(gopath, "pkg", "mod");
  const home = env.HOME || homedir();
  return isAbsolute(home) ? join(home, "go", "pkg", "mod") : undefined;
}

/** `module version` -> go.sum `h1:` hash, when every captured go.sum agrees. */
export function goSums(
  contexts: readonly Pick<ContextFile, "path" | "status" | "text">[],
): Map<string, string> {
  const sums = new Map<string, string | null>();
  for (const context of contexts) {
    if (posix.basename(context.path) !== "go.sum") continue;
    if (context.status !== "clean") continue;
    for (const line of context.text.split("\n")) {
      const [path, version, hash] = line.trim().split(/\s+/);
      if (!path || !version || !hash || version.endsWith("/go.mod")) continue;
      const key = `${path} ${version}`;
      const known = sums.get(key);
      sums.set(key, known === undefined || known === hash ? hash : null);
    }
  }
  return new Map(
    [...sums].filter((entry): entry is [string, string] => entry[1] !== null),
  );
}

/** The module cache's case encoding of a path or version: each capital becomes !lower. */
export const escapeModulePath = (path: string) =>
  path.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);

const MAX_FILE = 4 * 1024 * 1024;

/**
 * The package clause and build constraint of a Go file, read as the go
 * command reads a file's header: comments, then `package <name>`. A
 * `//go:build` line wins; without one, legacy `// +build` lines followed by
 * a blank line before the clause all hold.
 */
export function goHeader(
  text: string,
): { name: string; build?: string } | undefined {
  let at = 0;
  let modern: string | undefined;
  const legacy: { text: string; at: number }[] = [];
  let blank = -1;
  for (;;) {
    const space = /^[ \t\r\n]*/.exec(text.slice(at))![0];
    // A blank line: legacy lines before it are constraints.
    if (/\n[ \t\r]*\n/.test(space)) blank = at + space.length;
    at += space.length;
    if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      const line = text.slice(at, end < 0 ? undefined : end).trim();
      const go = /^\/\/go:build\s+(.+)$/.exec(line);
      if (go) modern ??= go[1]!.trim();
      const old = /^\/\/\s*\+build\s+(.+)$/.exec(line);
      if (old) legacy.push({ text: old[1]!.trim(), at });
      if (end < 0) return undefined;
      at = end;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) return undefined;
      at = end + 2;
    } else break;
  }
  const clause = /^package[ \t]+([\p{L}_][\p{L}\p{N}_]*)/u.exec(text.slice(at));
  if (!clause) return undefined;
  const lines = legacy.filter((line) => line.at < blank);
  const build =
    modern ??
    (lines.length
      ? lines.map((line) => `+build ${line.text}`).join("\n")
      : undefined);
  return { name: clause[1]!, ...(build === undefined ? {} : { build }) };
}

/** Where a package's verified source is, or why it cannot be read. */
export type PackageDirectory =
  | { directory: string; entries: string[] }
  | SourceMissing;

/**
 * The directory of the package at `importPath` in module `module@version` in
 * the module cache, with its entries. Undefined when go.sum does not pin the
 * version (the source cannot be checked); `not-downloaded` when the module is
 * not in the cache; `unreadable` when it cannot be read, the cached zip is not
 * go.sum's or the module has no such directory (a nested module, or no such
 * package).
 */
export function verifiedPackageDirectory(
  cache: string,
  sums: ReadonlyMap<string, string>,
  module: string,
  version: string,
  importPath: string,
): PackageDirectory | undefined {
  const sum = sums.get(`${module} ${version}`);
  if (!sum) return undefined;
  // One that is there and cannot be read is not waited for: it would count as
  // downloaded in every later run.
  const missing = (path: string, error: unknown): SourceMissing =>
    ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")
      ? { missing: "not-downloaded", lookedFor: path }
      : { missing: "unreadable" };
  const zipHash = join(
    "cache",
    "download",
    escapeModulePath(module),
    "@v",
    `${escapeModulePath(version)}.ziphash`,
  );
  let recorded: string;
  try {
    recorded = readFileSync(join(cache, zipHash), "utf8").trim();
  } catch (error) {
    return missing(zipHash, error);
  }
  if (recorded !== sum) return { missing: "unreadable" };
  const folder = `${escapeModulePath(module)}@${escapeModulePath(version)}`;
  const root = join(cache, folder);
  const sub = importPath === module ? "" : importPath.slice(module.length + 1);
  try {
    statSync(root);
  } catch (error) {
    return missing(folder, error);
  }
  const directory = join(root, sub);
  try {
    return { directory, entries: readdirSync(directory) };
  } catch {
    return { missing: "unreadable" };
  }
}

/**
 * The name of the package at `importPath` in module `module@version`, read
 * from its verified directory (`verifiedPackageDirectory`): `unreadable` when
 * its files there do not give one name for every ordinary build.
 */
export function cachedPackageName(
  cache: string,
  sums: ReadonlyMap<string, string>,
  module: string,
  version: string,
  importPath: string,
): PackageName | undefined {
  const found = verifiedPackageDirectory(
    cache,
    sums,
    module,
    version,
    importPath,
  );
  if (!found || "missing" in found) return found;
  const { directory, entries } = found;
  /** Each package name with the builds that compile one of its files. */
  const names = new Map<string, Formula>();
  for (const entry of entries) {
    if (
      !entry.endsWith(".go") ||
      entry.endsWith("_test.go") ||
      entry.startsWith(".") ||
      entry.startsWith("_")
    )
      continue;
    let text: string;
    try {
      const path = join(directory, entry);
      const stat = statSync(path);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_FILE) return { missing: "unreadable" };
      text = readFileSync(path, "utf8");
    } catch {
      return { missing: "unreadable" };
    }
    const header = goHeader(text);
    if (!header) return { missing: "unreadable" };
    const fact = fileFacts(entry);
    if (header.build !== undefined) fact.build = header.build;
    const formula = fileConstraint(fact);
    if (!formula) return { missing: "unreadable" };
    const known = names.get(header.name);
    names.set(header.name, known ? { k: "or", a: known, b: formula } : formula);
  }
  // The name of every ordinary build that compiles some of the package's
  // files and none of another name's (mixing names does not compile). A
  // name only some builds give, or none, is not proven.
  const possible: string[] = [];
  for (const [name, formula] of names) {
    const others = [...names]
      .filter(([other]) => other !== name)
      .map(([, other]): Formula => ({ k: "not", x: other }));
    const builds = satisfiableOrdinary([formula, ...others]);
    if (builds === undefined) return { missing: "unreadable" };
    if (builds) possible.push(name);
  }
  return possible.length === 1 && possible[0] !== "main"
    ? { name: possible[0]! }
    : { missing: "unreadable" };
}
