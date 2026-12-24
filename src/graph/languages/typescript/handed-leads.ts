// SPDX-License-Identifier: MIT
// Imports that no checker followed: of a file that is not read as source
// (unread-imports.ts), and of one that is where the module is not found, as
// by an alias of a bundler. Each can lead to a module of the checkout, and
// what it takes there can be a function whose callers are counted.
import { builtinModules } from "node:module";
import { posix } from "node:path";
import type { ContextFile } from "../../types.js";
import type { KeyedFacts } from "./handed-facts.js";

/** An import as written, the names it takes of the module (`default` too),
 * and whether it hands the module on as a whole. */
export type Lead = readonly [
  written: string,
  taken: readonly string[],
  whole: boolean,
];

/** A module's path without what an import may leave out or write otherwise. */
const stemOf = (path: string) =>
  path
    .replace(/[?#].*$/, "")
    .replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "")
    .replace(/(?:^|\/)index$/, "");
const lastOf = (path: string) => path.split("/").at(-1)!;
/** The package a bare import names. */
export const packageIn = (written: string) =>
  written
    .split("/")
    .slice(0, written.startsWith("@") ? 2 : 1)
    .join("/");
const builtins = new Set(builtinModules);

/** Where an import leads: to some of these modules, or to a package of the
 * checkout, by its folder, whose entry can give out anything in it. */
type Way = { to: ReadonlySet<string> } | { package: string };

export interface Checkout {
  way: (from: string, written: string) => Way | undefined;
  packageOf: (path: string) => string | undefined;
}
/** The checkout as an import can lead into it. */
export function checkoutOf(
  /** Every source file of the checkout. */
  sources: readonly string[],
  manifests: readonly ContextFile[],
): Checkout {
  const byStem = new Map<string, Set<string>>();
  const byLast = new Map<string, Set<string>>();
  const filled = new Set(sources.map((path) => posix.dirname(path)));
  for (const path of sources) {
    const stem = stemOf(path);
    for (const [index, key] of [
      [byStem, stem],
      [byLast, lastOf(stem)],
    ] as const) {
      const files = index.get(key);
      if (files) files.add(path);
      else index.set(key, new Set([path]));
    }
  }
  const { folders, names, outside } = packagesOf(manifests);
  const packageOf = (path: string) => {
    for (let at = posix.dirname(path); ; at = posix.dirname(at)) {
      if (folders.has(at)) return at;
      if (at === "." || at === "/" || at.startsWith("..")) return undefined;
    }
  };
  function way(from: string, written: string): Way | undefined {
    const last = lastOf(stemOf(written));
    if (/^\.{1,2}(?:\/|$)/.test(written)) {
      const at = posix.join(posix.dirname(from), written);
      const there = byStem.get(stemOf(at).replace(/\/$/, ""));
      if (there) return { to: there };
      // A folder with nothing of the checkout in it can be built from it. One
      // that has some has no such module.
      const folder = posix.dirname(at);
      const to =
        folder === posix.dirname(from) || filled.has(folder)
          ? undefined
          : byLast.get(last);
      return to && { to };
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(written)) return undefined;
    if (written.startsWith("/")) {
      // From the root of a site, which can be any folder.
      const stem = stemOf(written);
      const to = new Set(
        [...(byLast.get(last) ?? [])].filter((path) =>
          `/${stemOf(path)}`.endsWith(stem),
        ),
      );
      return { to };
    }
    const name = packageIn(written);
    const own = names.get(name);
    if (own) {
      if (name !== written) {
        const at = posix.join(own.folder, written.slice(name.length + 1));
        const to = byStem.get(stemOf(at)) ?? byLast.get(last);
        return to && { to };
      }
      return own.known ? undefined : { package: own.folder };
    }
    if (builtins.has(name) || outside.has(name)) return undefined;
    // An alias that something else resolves (`@/run`): by its last part.
    const to = byLast.get(last);
    return to && { to };
  }
  return { way, packageOf };
}
/** The checkout's packages by folder and by name, and the names of those it
 * takes from outside. */
function packagesOf(manifests: readonly ContextFile[]) {
  const folders = new Set<string>();
  /** `known`: what its entries show is followed apart (package-shown.ts). */
  const names = new Map<string, { folder: string; known: boolean }>();
  const outside = new Set<string>();
  for (const { path, text } of manifests) {
    if (posix.basename(path) !== "package.json") continue;
    let json: Record<string, unknown>;
    try {
      json = (JSON.parse(text) ?? {}) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (/(?:^|\/)node_modules\//.test(path)) {
      if (typeof json.name === "string") outside.add(json.name);
      continue;
    }
    const folder = posix.dirname(path);
    folders.add(folder);
    if (typeof json.name === "string")
      names.set(json.name, {
        folder,
        known:
          json.private !== true && !!(json.exports ?? json.main ?? json.module),
      });
    for (const field of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ])
      for (const name of Object.keys((json[field] ?? {}) as object))
        outside.add(name);
  }
  return { folders, names, outside };
}

/** Finds a use of a function, or of an object that holds some, that a lead
 * can make: by the modules that show it, and under which names. */
export function leadsAmong(
  leads: readonly (readonly [file: string, leads: readonly Lead[]])[],
  { way, packageOf }: Checkout,
): (
  shownBy: readonly (readonly [module: string, names: readonly string[]])[],
  /** What an object that is shown has the function under. */
  member?: string,
) => string | undefined {
  interface Followed {
    file: string;
    taken: ReadonlySet<string>;
    whole: boolean;
  }
  const toModule = new Map<string, Followed[]>();
  const toPackage = new Map<string, Followed[]>();
  const add = (index: Map<string, Followed[]>, key: string, one: Followed) => {
    const known = index.get(key);
    if (known) known.push(one);
    else index.set(key, [one]);
  };
  for (const [file, all] of leads)
    for (const [written, taken, whole] of all) {
      const found = way(file, written);
      if (!found) continue;
      const one = { file, taken: new Set(taken), whole };
      if ("to" in found)
        for (const module of found.to) add(toModule, module, one);
      else add(toPackage, found.package, one);
    }
  return (shownBy, member) => {
    for (const [module, names] of shownBy) {
      const leading = [
        ...(toModule.get(module) ?? []),
        ...(toPackage.get(packageOf(module) ?? "") ?? []),
      ];
      for (const { file, taken, whole } of leading)
        if (
          whole ||
          names.some((name) => taken.has(name)) ||
          (member !== undefined && taken.has(member))
        )
          return file;
    }
    return undefined;
  };
}
/** Under which names files show a declaration to others. */
export const showings = (
  said: readonly (readonly [file: string, facts: KeyedFacts])[],
): [string, readonly string[]][] =>
  said.flatMap(([file, { shows }]) => (shows ? [[file, shows]] : []));
