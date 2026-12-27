// SPDX-License-Identifier: MIT
/**
 * The source that a package's own package.json means by an entry whose file is
 * not there: no proof of what the file is made of, but whose names it can have.
 */
import { posix } from "node:path";
import { pathsWithin, toVirtual } from "./project-paths.js";
import type { Manifest } from "./workspace.js";

const extension = /(?:\.d)?\.([cm]?)[jt]sx?$/;
const typed = /(?<!\.d)\.[cm]?tsx?$/;
/** A file by whichever extension it is looked for: `main.js` and `main.d.ts`
 * are one, `main.cjs` is another. */
const module = (file: string) => file.replace(extension, "\0$1");
const formatOf = (file: string) => extension.exec(file)?.[1];
/** What a file is called: `diff/index.ts` is `diff` too. */
const namesOf = (file: string) => {
  const name = posix.basename(file).replace(extension, "");
  return name === "index"
    ? [name, posix.basename(posix.dirname(file))]
    : [name];
};

/** An entry's file that is not there, and the sources that it can mean. */
interface Stated {
  readonly module: string;
  readonly sources: readonly string[];
}

export function entrySources(
  manifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
) {
  const packages = new Map(
    manifests.map(({ path, json }) => [posix.dirname(toVirtual(path)), json]),
  );
  const has = (file: string) => originals.has(file.slice(1));
  /** The sources of each package by `pathsWithin`. */
  let byPath: Map<string, Map<string, string[]>> | undefined;
  function sourcesOf(root: string): ReadonlyMap<string, readonly string[]> {
    if (!byPath) {
      byPath = new Map([...packages.keys()].map((each) => [each, new Map()]));
      for (const file of originals.keys()) {
        if (!typed.test(file)) continue;
        const path = toVirtual(file);
        let own = posix.dirname(path);
        while (own !== "/" && !packages.has(own)) own = posix.dirname(own);
        const found = byPath.get(own);
        for (const within of new Set(found && pathsWithin(own, path)))
          found!.set(within, [...(found!.get(within) ?? []), path]);
      }
    }
    return byPath.get(root) ?? new Map<string, string[]>();
  }

  /** The files that package.json states and that are not there. */
  function statedBy(root: string): Stated[] {
    const { exports, types, typings, module: esm, main } = packages.get(root)!;
    const stated: Stated[] = [];
    /** `beside`: the sources named in the same entry, on the way to `value`. */
    const visit = (value: unknown, beside: readonly string[]): void => {
      if (typeof value === "string") {
        const file = posix.resolve(root, value);
        if (!extension.test(file) || has(file)) return;
        const fits = (source: string) =>
          ["", formatOf(file)].includes(formatOf(source));
        const named = beside.filter(
          (source) =>
            fits(source) &&
            namesOf(source).some((name) => namesOf(file).includes(name)),
        );
        const alike = pathsWithin(root, file)
          .flatMap((within) => sourcesOf(root).get(within) ?? [])
          .filter(fits);
        // Where both speak, the one that both mean.
        const both = named.filter((source) => alike.includes(source));
        const sources = both.length ? both : [...named, ...alike];
        stated.push({ module: module(file), sources });
      } else if (value !== null && typeof value === "object") {
        const named = Object.values(value)
          .filter((each): each is string => typeof each === "string")
          .map((each) => posix.resolve(root, each))
          .filter((file) => typed.test(file) && has(file));
        for (const each of Object.values(value))
          visit(each, [...beside, ...named]);
      }
    };
    const entries: unknown[] =
      exports !== null &&
      typeof exports === "object" &&
      Object.keys(exports).some((key) => key.startsWith("."))
        ? Object.values(exports)
        : [exports];
    for (const each of [...entries, types, typings, esm, main]) visit(each, []);
    return stated;
  }
  const known = new Map<string, Stated[]>();
  function statedOf(root: string): Stated[] {
    let stated = known.get(root);
    if (!stated) {
      stated = packages.has(root) ? statedBy(root) : [];
      known.set(root, stated);
    }
    return stated;
  }
  /** The one source meant by the entry of the package at `root` that the
   * compiler looked for in vain: `missing`, each file that it tried. */
  function sourceOf(
    root: string,
    missing: readonly string[],
  ): string | undefined {
    const tried = new Set(missing.map(module));
    const found = new Set(
      statedOf(root)
        .filter((each) => tried.has(each.module))
        .flatMap(({ sources }) => sources),
    );
    const [only] = found;
    return found.size === 1 ? only!.slice(1) : undefined;
  }
  let all: Set<string> | undefined;
  /** Whether an entry of some package can mean this file. */
  const canMean = (path: string): boolean => {
    all ??= new Set(
      [...packages.keys()].flatMap((root) =>
        statedOf(root).flatMap(({ sources }) => sources),
      ),
    );
    return all.has(toVirtual(path));
  };
  return { sourceOf, canMean };
}
