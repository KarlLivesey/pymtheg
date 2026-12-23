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
import type { PackageBuilds } from "./toolchain-project-file.js";

type Link = AnalyzedFile["result"]["links"][number];

/** One build of a package. */
export interface Build {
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
    /** Folders with only tests, benches and examples. */
    dev: readonly string[];
  }[];
}

export const build = (
  flags: readonly string[],
  unsure: readonly string[] = [],
): Build => {
  const open = new Set(unsure);
  return { flags: new Set(flags), unknown: (flag) => open.has(flag) };
};
export const openBuilds = (
  packages: readonly PackageBuilds[] = [],
): Builds => ({
  packages: packages.map(({ folder, flags, units, shipped, unsure, dev }) => ({
    folder,
    dev,
    indexed: build(flags),
    builds: units?.map((each) => build(each, unsure)) ?? [build(flags)],
    shipped: shipped?.map((each) => build(each, unsure)) ?? [],
  })),
});

const nothing: Build = {
  flags: new Set(),
  unknown: (flag) => flag !== "test",
};
export const UNKNOWN = {
  indexed: nothing,
  builds: [nothing],
  shipped: [],
  dev: [],
};

/** Finds the builds of the package a file is in. */
export type FindPackage = (
  file: string,
) => Builds["packages"][number] | undefined;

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
export function placeIn(
  find: FindPackage,
  file: string,
  conditions: readonly string[],
) {
  const home = find(file);
  const value = (each: readonly string[], build: Build, test: boolean) =>
    valueOf(each, build.flags, test, build.unknown);
  // Never built without dev-dependencies.
  const tests =
    !!home?.dev.some((folder) => file.startsWith(`${folder}/`)) ||
    (home ?? UNKNOWN).builds.every(
      (each) => value(conditions, each, false) === false,
    );
  /** The builds a place meets those of the item's package in. */
  const met = (where: string) => {
    const there = find(where);
    const { builds, shipped } = there ?? UNKNOWN;
    return (tests ? builds : [...builds, ...shipped]).flatMap((build) =>
      [false, true]
        .filter(
          (test) =>
            !(test && there !== home) &&
            !(there === home && value(conditions, build, test) === false),
        )
        .map((test) => ({ build, test })),
    );
  };
  const decides = (written: readonly string[], where: string): boolean => {
    const there = find(where);
    // What the place itself needs holds wherever the place is.
    const theirs =
      there === home
        ? written.filter((each) => !conditions.includes(each))
        : written;
    if (!theirs.length) return false;
    const { indexed } = there ?? UNKNOWN;
    // What rust-analyzer read: every feature some unit has, and `test`.
    const seen = new Set([value(theirs, indexed, true)]);
    for (const { build, test } of met(where))
      seen.add(value(theirs, build, test));
    return seen.size > 1;
  };
  /** Whether a place can be in a build unlike the indexed one. */
  const unlike = (where: string): boolean => {
    const { indexed } = find(where) ?? UNKNOWN;
    return met(where).some(
      ({ build, test }) =>
        !test ||
        build.flags.size !== indexed.flags.size ||
        [...build.flags].some((flag) => !indexed.flags.has(flag)),
    );
  };
  return { decides, unlike, met, value, home, conditions };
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
  const site = [...((rest.conditions ?? []) as Json[]).map(String), ...module];
  const place = placeIn((where) => packageOf(builds, where), file, site);
  return differsAt(selection, place, file, link, rest, tcTrace, target);
}

/** The same, for the builds of one place. */
export function differsAt(
  selection: SelectionFacts,
  { decides, unlike }: Pick<ReturnType<typeof placeIn>, "decides" | "unlike">,
  file: string,
  link: Link,
  rest: Record<string, Json>,
  tcTrace: Json | undefined,
  target: string | undefined,
): boolean {
  const trace = (tcTrace ?? {}) as { receiver?: boolean; entries?: Entry[] };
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
        (decides(
          [...fact.conditions, ...(selection.moduleChain.get(id) ?? [])],
          fact.file,
        ) ||
          fact.macroConditions.some((each) => decides([each], fact.file)) ||
          (fact.macroUnread && unlike(fact.file)))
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
