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
import { valueOf, wantedFeatures } from "./cfg.js";
import { inScopeChain, type SelectionFacts } from "./index-selection-facts.js";
import { importSelects, type Entry } from "./index-selection.js";
import { packageOf } from "./toolchain-inactive.js";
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
    /** Folders with only tests, benches and examples. */
    dev: readonly string[];
  }[];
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
): Builds => ({
  packages: packages.map(({ folder, flags, units, shipped, unsure, dev }) => ({
    folder,
    dev,
    indexed: build(flags),
    builds: units?.map((each) => build(each, unsure)) ?? [build(flags)],
    shipped: shipped?.map((each) => build(each, unsure)) ?? [],
  })),
});

const FEATURE = /^feature="(.*)"$/;

/**
 * The builds of a run with more features on, as code of a file sees them
 * that asks for some: the default ones, those it names and what Cargo turns
 * on with them, in every package of the project.
 */
export function narrowBuilds(
  base: readonly PackageBuilds[],
  on: readonly PackageBuilds[],
): (file: string, conditions: readonly string[]) => Builds {
  const made = new Map<string, Builds>();
  const defaults = new Map(base.map(({ folder, flags }) => [folder, flags]));
  const byName = new Map(on.map((pkg) => [pkg.name, pkg]));
  return (file, conditions) => {
    const home = packageOf(on, file);
    const wants = conditions.flatMap((each) => wantedFeatures(each)).sort();
    const key = JSON.stringify([home?.folder, wants]);
    const known = made.get(key);
    if (known) return known;
    const enabled = new Map(on.map((pkg) => [pkg, new Set<string>()]));
    const open: [PackageBuilds, string][] = [];
    for (const pkg of on)
      for (const flag of defaults.get(pkg.folder) ?? []) {
        const name = FEATURE.exec(flag)?.[1];
        if (name !== undefined) open.push([pkg, name]);
      }
    if (home) for (const name of wants) open.push([home, name]);
    for (let next = open.pop(); next; next = open.pop()) {
      const [pkg, name] = next;
      if (enabled.get(pkg)!.has(name)) continue;
      enabled.get(pkg)!.add(name);
      for (const turnedOn of pkg.features?.[name] ?? []) {
        const [dep, feature] = turnedOn.split("/");
        if (feature === undefined) open.push([pkg, turnedOn]);
        else {
          const other = byName.get(dep!.replace(/\?$/, ""));
          if (other) open.push([other, feature]);
        }
      }
    }
    const narrow = openBuilds(
      on.map((pkg) => ({
        folder: pkg.folder,
        flags: pkg.flags,
        off: pkg.off,
        on: pkg.on,
        dev: pkg.dev,
        units: [
          [
            ...pkg.flags.filter((flag) => !FEATURE.test(flag)),
            ...[...enabled.get(pkg)!].map(
              (name) => `feature=${JSON.stringify(name)}`,
            ),
          ],
        ],
      })),
    );
    made.set(key, narrow);
    return narrow;
  };
}

const nothing: Build = {
  flags: new Set(),
  unknown: (flag) => flag !== "test",
};
const UNKNOWN = { indexed: nothing, builds: [nothing], shipped: [], dev: [] };

/** Whether conditions decide between the builds a place is in. */
function placeIn(all: Builds, file: string, conditions: readonly string[]) {
  const home = packageOf(all.packages, file);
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
    const there = packageOf(all.packages, where);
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
    const there = packageOf(all.packages, where);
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
    const { indexed } = packageOf(all.packages, where) ?? UNKNOWN;
    return met(where).some(
      ({ build, test }) =>
        !test ||
        build.flags.size !== indexed.flags.size ||
        [...build.flags].some((flag) => !indexed.flags.has(flag)),
    );
  };
  return { decides, unlike };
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
  const { decides, unlike } = placeIn(builds, file, site);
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
