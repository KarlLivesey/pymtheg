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

/** Where an import leads: to some of these modules, or to a place that is not
 * known, which may give out anything of the checkout, and as a whole what is
 * in this package. */
type Way = { to: ReadonlySet<string> } | { package: string | undefined };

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
    if (written.includes("${")) return { package: undefined };
    if (/^\.{1,2}(?:\/|$)/.test(written)) {
      const at = posix.join(posix.dirname(from), written);
      const to = byStem.get(stemOf(at).replace(/\/$/, ""));
      // Nothing there: what a build puts there can be made of anything.
      return to ? { to } : { package: packageOf(at) };
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(written)) return undefined;
    if (written.startsWith("/")) {
      // From the root of a site, which can be any folder.
      const stem = stemOf(written);
      const to = new Set(
        [...(byLast.get(lastOf(stem)) ?? [])].filter((path) =>
          `/${stemOf(path)}`.endsWith(stem),
        ),
      );
      return to.size ? { to } : { package: undefined };
    }
    const name = packageIn(written);
    const folder = names.get(name);
    if (folder !== undefined) return { package: folder };
    if (builtins.has(name) || outside.has(name)) return undefined;
    // An alias that something else resolves (`@/run`): by its last part.
    const to = byLast.get(lastOf(stemOf(written)));
    return to ? { to } : { package: undefined };
  }
  return { way, packageOf };
}
/** The checkout's packages by folder and by name, and the names of those it
 * takes from outside. */
function packagesOf(manifests: readonly ContextFile[]) {
  const folders = new Set<string>();
  const names = new Map<string, string>();
  const outside = new Set<string>();
  for (const { path, text } of manifests) {
    if (posix.basename(path) !== "package.json") continue;
    let json: Record<string, unknown>;
    try {
      json = (JSON.parse(text) ?? {}) as Record<string, unknown>;
    } catch {
      continue;
    }
    const folder = posix.dirname(path);
    folders.add(folder);
    if (typeof json.name === "string") names.set(json.name, folder);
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
) => string | undefined {
  interface Followed {
    file: string;
    taken: ReadonlySet<string>;
    whole: boolean;
  }
  const toModule = new Map<string, Followed[]>();
  const named = new Map<string, string>();
  /** Taken as a whole, by the package it can be made of. */
  const packages = new Map<string, Followed[]>();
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
      if ("to" in found) for (const module of found.to) add(toModule, module, one);
      else {
        for (const name of taken)
          if (name !== "default" && !named.has(name)) named.set(name, file);
        if (found.package !== undefined && (whole || one.taken.has("default")))
          add(packages, found.package, one);
      }
    }
  return (shownBy) => {
    for (const [module, names] of shownBy) {
      for (const { file, taken, whole } of toModule.get(module) ?? [])
        if (whole || names.some((name) => taken.has(name))) return file;
      for (const name of names) if (named.has(name)) return named.get(name);
      for (const { file, taken, whole } of packages.get(
        packageOf(module) ?? "",
      ) ?? [])
        if (whole || (names.includes("default") && taken.has("default")))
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
