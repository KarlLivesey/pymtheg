// SPDX-License-Identifier: MIT
/**
 * The source that a package's own package.json means by an entry whose file is
 * not there: no proof of what the file is made of, but whose names it can have.
 */
import { posix } from "node:path";
import { pathsWithin, toVirtual } from "./project-paths.js";
import type { Manifest } from "./workspace.js";

const code = /\.[cm]?[jt]sx?$/;
const typed = /(?<!\.d)\.[cm]?tsx?$/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

export function entrySources(
  manifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
) {
  const packages = new Map(
    manifests.map(({ path, json }) => [posix.dirname(toVirtual(path)), json]),
  );
  /** The sources of each package by `pathsWithin`; null for two alike. */
  let byPath: Map<string, Map<string, string | null>> | undefined;
  function sourcesOf(root: string): ReadonlyMap<string, string | null> {
    if (!byPath) {
      byPath = new Map([...packages.keys()].map((each) => [each, new Map()]));
      for (const file of originals.keys()) {
        if (!typed.test(file)) continue;
        const path = toVirtual(file);
        let own = posix.dirname(path);
        while (own !== "/" && !packages.has(own)) own = posix.dirname(own);
        const found = byPath.get(own);
        for (const within of new Set(found && pathsWithin(own, path)))
          found!.set(within, found!.has(within) ? null : path);
      }
    }
    return byPath.get(root) ?? new Map<string, string | null>();
  }

  /** What package.json says of an entry: `""` is the package's own name. */
  function entryIn(
    { exports, main, module, types, typings }: Record<string, unknown>,
    subpath: string,
  ): unknown {
    if (exports === undefined)
      return subpath ? undefined : [types, typings, module, main];
    return isObject(exports) &&
      Object.keys(exports).some((key) => key.startsWith("."))
      ? exports["." + subpath]
      : subpath
        ? undefined
        : exports;
  }
  function meant(root: string, subpath: string): string | undefined {
    const json = packages.get(root);
    const entry = json && entryIn(json, subpath);
    const files: string[] = [];
    const pending = [entry];
    for (const value of pending)
      if (isObject(value)) pending.push(...Object.values(value));
      else if (typeof value === "string" && code.test(value))
        files.push(posix.resolve(root, value));
    const has = (file: string) => originals.has(file.slice(1));
    const missing = files.filter((file) => !has(file));
    if (!missing.length) return undefined;
    // One that the entry names itself, for whichever way it is loaded.
    const named = new Set(
      (isObject(entry) ? Object.values(entry) : [])
        .filter((value): value is string => typeof value === "string")
        .map((value) => posix.resolve(root, value))
        .filter((file) => typed.test(file) && has(file)),
    );
    const found = named.size
      ? named
      : new Set(
          missing
            .flatMap((file) => pathsWithin(root, file))
            .map((within) => sourcesOf(root).get(within))
            .filter((source) => source !== undefined),
        );
    const [only] = found;
    return found.size === 1 && only ? only.slice(1) : undefined;
  }
  const known = new Map<string, string | undefined>();
  /** The source meant by a package's entry, by its folder and the rest of the
   * name that is imported. */
  function sourceOf(root: string, subpath: string): string | undefined {
    const key = `${root}\0${subpath}`;
    if (!known.has(key)) known.set(key, meant(root, subpath));
    return known.get(key);
  }
  let all: Set<string> | undefined;
  return {
    sourceOf,
    /** Whether an entry of some package means this file. */
    isMeant: (path: string): boolean => {
      if (!all) {
        all = new Set();
        for (const [root, { exports }] of packages)
          for (const key of [
            ".",
            ...(isObject(exports) ? Object.keys(exports) : []),
          ]) {
            const source = key.startsWith(".")
              ? sourceOf(root, key.slice(1))
              : undefined;
            if (source !== undefined) all.add(source);
          }
      }
      return all.has(path);
    },
  };
}
