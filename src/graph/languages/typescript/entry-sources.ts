// SPDX-License-Identifier: MIT
/**
 * The source that a package's own package.json means by an entry whose file is
 * not there: no proof of what the file is made of, but whose names it can have.
 */
import { posix } from "node:path";
import { extension, pathsWithin, toVirtual } from "./project-paths.js";
import type { Manifest } from "./workspace.js";

const typed = /(?<!\.d)\.[cm]?tsx?$/;
/** A file by whichever extension it is looked for: `main.js` and `main.d.ts`
 * are one, `main.cjs` is another. */
const module = (file: string) => file.replace(extension, "\0$1");
const formatOf = (file: string) => extension.exec(file)?.[1];
/** The paths of a source by which an output can be of it (`pathsWithin`):
 * `src/diff/index.ts` is `diff` too. */
const sourcePaths = (root: string, source: string) => {
  const folder = posix.dirname(source);
  return [
    ...pathsWithin(root, source),
    ...(/^index\./.test(posix.basename(source)) && folder !== root
      ? pathsWithin(root, folder)
      : []),
  ];
};
/** Whether a source named in an entry can be that of its `output`: the whole
 * path of the output, below its folder, is the end of the source's
 * (`dist/index.js`, `src/public/index.ts`). One whose path says for which
 * condition it is, is for that one only: `browser: "./src/browser/index.ts"`. */
function canBeOf(
  root: string,
  output: string,
  [condition, source]: readonly [string, string],
): boolean {
  const [, path] = pathsWithin(root, output);
  return (
    !pathsWithin(root, source)[0]!.split("/").includes(condition) &&
    sourcePaths(root, source).some((each) => `/${each}`.endsWith(`/${path}`))
  );
}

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
  /** The sources of each package by `sourcePaths`. */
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
        for (const within of new Set(found && sourcePaths(own, path)))
          found!.set(within, [...(found!.get(within) ?? []), path]);
      }
    }
    return byPath.get(root) ?? new Map<string, string[]>();
  }

  /** The files that package.json states and that are not there. */
  function statedBy(root: string): Stated[] {
    const { exports, types, typings, module: esm, main } = packages.get(root)!;
    const stated: Stated[] = [];
    /** `beside`: the sources named in the same entry, each by its condition,
     * on the way to `value`. */
    const visit = (
      value: unknown,
      beside: readonly (readonly [string, string])[],
    ): void => {
      if (typeof value === "string") {
        const file = posix.resolve(root, value);
        if (!extension.test(file) || has(file)) return;
        const fits = (source: string) =>
          ["", formatOf(file)].includes(formatOf(source));
        const named = beside
          .filter((each) => fits(each[1]) && canBeOf(root, file, each))
          .map(([, source]) => source);
        const alike = pathsWithin(root, file)
          .flatMap((within) => sourcesOf(root).get(within) ?? [])
          .filter(fits);
        // Where both speak, the one that both mean.
        const both = named.filter((source) => alike.includes(source));
        const sources = both.length ? both : [...named, ...alike];
        stated.push({ module: module(file), sources });
      } else if (value !== null && typeof value === "object") {
        const named = Object.entries(value).flatMap(([condition, each]) => {
          if (typeof each !== "string") return [];
          const file = posix.resolve(root, each);
          return typed.test(file) && has(file)
            ? [[condition, file] as const]
            : [];
        });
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
