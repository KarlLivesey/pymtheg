// SPDX-License-Identifier: MIT
/**
 * An answer names an item in the one configuration rust-analyzer indexed.
 * Cargo may build the same package more than once: with and without `test`,
 * and with other features for a build script than for the program. So an
 * answer stands only when the item, and the `use` that brought it, are in
 * every build of the place what they are in the indexed one. A place in another package only ever meets
 * a package built without `test`.
 */
import type { AnalyzedFile, Json } from "../../types.js";
import { valueOf } from "./cfg.js";
import { inScopeChain, type SelectionFacts } from "./index-selection-facts.js";
import { importSelects, type Entry } from "./index-selection.js";
import { moduleFiles } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

type Link = AnalyzedFile["result"]["links"][number];

/** One build of a package. */
interface Build {
  flags: ReadonlySet<string>;
  unknown: (flag: string) => boolean;
}

export interface Builds {
  packages: readonly {
    folder: string;
    indexed: Build;
    builds: Build[];
    /** One more for code that can be in the shipped program. */
    shipped: Build[];
  }[];
  /** Files only tests, benches and examples have. */
  dev: ReadonlySet<string>;
}

const build = (
  flags: readonly string[],
  unsure: readonly string[] = [],
): Build => {
  const open = new Set(unsure);
  return { flags: new Set(flags), unknown: (flag) => open.has(flag) };
};
export const openBuilds = (
  packages: readonly PackageBuilds[] = [],
  sources: ReadonlyMap<string, Pick<AnalyzedFile, "result">>,
): Builds => ({
  dev: moduleFiles(
    packages.flatMap((pkg) => pkg.dev),
    sources,
  ),
  packages: packages.map(({ folder, flags, units, shipped, unsure }) => ({
    folder,
    indexed: build(flags),
    builds: units?.map((each) => build(each, unsure)) ?? [build(flags)],
    shipped: shipped?.map((each) => build(each, unsure)) ?? [],
  })),
});

const nothing: Build = {
  flags: new Set(),
  unknown: (flag) => flag !== "test",
};
const UNKNOWN = { indexed: nothing, builds: [nothing], shipped: [] };

/** The package a file belongs to: the deepest folder that holds it. */
function packageOf({ packages }: Builds, file: string) {
  let best: Builds["packages"][number] | undefined;
  for (const each of packages)
    if (
      (each.folder === "" || file.startsWith(`${each.folder}/`)) &&
      (!best || each.folder.length > best.folder.length)
    )
      best = each;
  return best;
}

/** Whether conditions decide between the builds a place is in. */
function placeIn(all: Builds, file: string, conditions: readonly string[]) {
  const home = packageOf(all, file);
  const value = (each: readonly string[], build: Build, test: boolean) =>
    valueOf(each, build.flags, test, build.unknown);
  // Never built without dev-dependencies.
  const tests =
    all.dev.has(file) ||
    (home ?? UNKNOWN).builds.every(
      (each) => value(conditions, each, false) === false,
    );
  return (written: readonly string[], where: string): boolean => {
    const there = packageOf(all, where);
    // What the place itself needs holds wherever the place is.
    const theirs =
      there === home
        ? written.filter((each) => !conditions.includes(each))
        : written;
    if (!theirs.length) return false;
    const { indexed, builds, shipped } = there ?? UNKNOWN;
    // What rust-analyzer read: every feature some unit has, and `test`.
    const seen = new Set([value(theirs, indexed, true)]);
    for (const build of tests ? builds : [...builds, ...shipped])
      for (const test of [false, true]) {
        if (test && there !== home) continue;
        if (there === home && value(conditions, build, test) === false)
          continue;
        seen.add(value(theirs, build, test));
      }
    return seen.size > 1;
  };
}

/** Whether what an answer names is there in only some of those builds. */
export function differsByBuild(
  selection: SelectionFacts,
  builds: Builds,
  file: string,
  link: Link,
  rest: Record<string, Json>,
  /** The conditions of the module the file is. */
  module: readonly string[],
  tcTrace: Json | undefined,
  target: string | undefined,
): boolean {
  const trace = (tcTrace ?? {}) as { receiver?: boolean; entries?: Entry[] };
  const site = [...((rest.conditions ?? []) as Json[]).map(String), ...module];
  const decides = placeIn(builds, file, site);
  // A method is judged by the one it names. What the function mentions on
  // the way to a value says too much: most of it has no part in its type.
  const entries = trace.receiver ? [] : (trace.entries ?? []);
  const items = [
    ...entries.filter((entry) => entry.k === "item"),
    ...(target ? [{ k: "item" as const, id: target }] : []),
  ];
  if (
    items.some(({ id }) => {
      const fact = selection.symbolFact.get(id);
      return (
        !!fact &&
        decides(
          [...fact.conditions, ...(selection.moduleChain.get(id) ?? [])],
          fact.file,
        )
      );
    })
  )
    return true;
  if (trace.receiver) return false;
  const scope = typeof rest.scope === "string" ? rest.scope : "";
  const written =
    typeof rest.pathSyntax === "string" ? rest.pathSyntax : link.targetName;
  const first = /^\s*(?:r#)?([\w$]+)/.exec(written)?.[1];
  return (
    (selection.importsByFile.get(file) ?? []).some(
      (use) =>
        !use.glob &&
        use.name === first &&
        inScopeChain(use.scope, scope) &&
        decides(use.conditions, file),
    ) || importSelects(selection, items, file, scope, decides)
  );
}
