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
import { alternatives, valueOf } from "./cfg.js";
import { inScopeChain, type SelectionFacts } from "./index-selection-facts.js";
import {
  importSelects,
  type Entry,
  type FunctionTraces,
} from "./index-selection.js";
import {
  functionVersions,
  methodDiffers,
  pathDiffers,
  type FunctionVersions,
  type PlaceBuilds,
} from "./index-versions.js";
import { packageOf } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

type Link = AnalyzedFile["result"]["links"][number];

/** One build of a package. */
interface Build {
  flags: ReadonlySet<string>;
  unknown: (flag: string) => boolean;
}

/** What one place asks of the builds it is in. */
interface Place extends PlaceBuilds {
  /** Whether a place can be in a build unlike the indexed one. */
  unlike: (where: string) => boolean;
  /** By function, where its trace meets another version. */
  versions: Map<string, FunctionVersions>;
}

export interface Builds {
  /** The project's crates, as a path names them; unknown without a build. */
  crates: ReadonlySet<string>;
  /** What places ask of these builds, worked out once each (`placeOf`). */
  places: Map<string, Place>;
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
  crates: new Set(
    packages.flatMap(({ name }) => (name ? [name.replaceAll("-", "_")] : [])),
  ),
  places: new Map(),
  packages: packages.map(({ folder, flags, units, shipped, unsure, dev }) => ({
    folder,
    dev,
    indexed: build(flags),
    builds: units?.map((each) => build(each, unsure)) ?? [build(flags)],
    shipped: shipped?.map((each) => build(each, unsure)) ?? [],
  })),
});

const FEATURE = /^feature="(.*)"$/;

const flagOf = (name: string) => `feature=${JSON.stringify(name)}`;
const featuresOf = (flags: readonly string[] = []) =>
  flags.flatMap((flag) => FEATURE.exec(flag)?.[1] ?? []);

/** Features of the project's packages with all that Cargo turns on for them. */
function turnedOn(
  packages: readonly PackageBuilds[],
  asked: readonly (readonly [PackageBuilds, string])[],
): ReadonlyMap<PackageBuilds, ReadonlySet<string>> {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const enabled = new Map(packages.map((pkg) => [pkg, new Set<string>()]));
  const open = [...asked];
  for (let next = open.pop(); next; next = open.pop()) {
    const [pkg, name] = next;
    if (enabled.get(pkg)!.has(name)) continue;
    enabled.get(pkg)!.add(name);
    for (const each of pkg.features?.[name] ?? []) {
      const [dep, feature] = each.split("/");
      if (feature === undefined) open.push([pkg, each]);
      else {
        const other = byName.get(dep!.replace(/\?$/, ""));
        if (other) open.push([other, feature]);
      }
    }
  }
  return enabled;
}

/**
 * The builds of a run with more features on, as code of a file sees them
 * that asks for some: for each way to turn the code on, the default features,
 * those of that way and what Cargo turns on with them, in every package of
 * the project. Undefined when there are too many ways, or none is known.
 */
export function narrowBuilds(
  base: readonly PackageBuilds[],
  on: readonly PackageBuilds[],
): (file: string, conditions: readonly string[]) => Builds[] | undefined {
  const made = new Map<string, Builds[] | undefined>();
  const defaults = new Map(base.map(({ folder, flags }) => [folder, flags]));
  const same = (a: ReadonlySet<string>, b: readonly string[]) =>
    a.size === b.length && b.every((name) => a.has(name));
  const narrow = (
    home: PackageBuilds | undefined,
    way: ReadonlyMap<string, boolean>,
  ): Builds[] => {
    const wants: string[] = [];
    const without = new Set<string>();
    const flags = new Set(home?.flags);
    for (const [part, value] of way) {
      const name = FEATURE.exec(part)?.[1];
      if (name !== undefined) {
        if (value) wants.push(name);
        else without.add(name);
      } else if (part !== "test" && !part.includes("?"))
        if (flags.has(part) !== value)
          // Another platform's way.
          return [];
    }
    const asked: [PackageBuilds, string][] = home
      ? wants.map((name) => [home, name])
      : [];
    for (const pkg of on)
      for (const name of featuresOf(defaults.get(pkg.folder)))
        if (
          pkg !== home ||
          ![...without].some((each) =>
            turnedOn(on, [[pkg, name]])
              .get(pkg)!
              .has(each),
          )
        )
          asked.push([pkg, name]);
    const enabled = turnedOn(on, asked);
    if (home && [...without].some((name) => enabled.get(home)!.has(name)))
      return [];
    return [
      openBuilds(
        on.map(({ folder, flags, unsure = [], off, on, dev, ...pkg }) => {
          const features = enabled.get(
            [...enabled.keys()].find((each) => each.folder === folder)!,
          )!;
          const first = defaults.get(folder) ?? [];
          const plain = (some: readonly string[]) =>
            some.filter((flag) => !FEATURE.test(flag));
          // What a build script prints for other features is not known.
          const known = same(features, featuresOf(first))
            ? first
            : same(features, featuresOf(flags))
              ? flags
              : undefined;
          const open = known
            ? []
            : [
                ...plain(flags).filter((flag) => !first.includes(flag)),
                ...plain(first).filter((flag) => !flags.includes(flag)),
              ];
          return {
            ...{ ...pkg, folder, flags, off, on, dev },
            unsure: [...unsure, ...open],
            units: [[...plain(known ?? flags), ...[...features].map(flagOf)]],
          };
        }),
      ),
    ];
  };
  return (file, conditions) => {
    const home = packageOf(on, file);
    const key = JSON.stringify([home?.folder, conditions]);
    if (made.has(key)) return made.get(key);
    const ways = alternatives(conditions)?.flatMap((way) => narrow(home, way));
    const builds = ways?.length ? ways : undefined;
    made.set(key, builds);
    return builds;
  };
}

const nothing: Build = {
  flags: new Set(),
  unknown: (flag) => flag !== "test",
};
const UNKNOWN = { indexed: nothing, builds: [nothing], shipped: [], dev: [] };

/** Whether conditions decide between the builds a place is in. */
function placeIn(
  all: Builds,
  file: string,
  conditions: readonly string[],
): Place {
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
  const elsewhere = (written: readonly string[], where: string): boolean => {
    const there = packageOf(all.packages, where);
    const { indexed } = there ?? UNKNOWN;
    return (
      value(written, indexed, true) === false &&
      met(where).some(
        ({ build, test }) => value(written, build, test) !== false,
      )
    );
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
  const local = (crate: string) =>
    !all.crates.size ||
    all.crates.has(crate) ||
    ["crate", "self", "super", "$crate"].includes(crate);
  const versions = new Map<string, FunctionVersions>();
  return { decides, elsewhere, local, unlike, versions };
}

/** One place's builds, worked out once per set of conditions. */
function placeOf(builds: Builds, file: string, site: readonly string[]): Place {
  const home = packageOf(builds.packages, file);
  const dev = home?.dev.find((folder) => file.startsWith(`${folder}/`));
  const key = JSON.stringify([home?.folder, dev, site]);
  let place = builds.places.get(key);
  if (!place) builds.places.set(key, (place = placeIn(builds, file, site)));
  return place;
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
  functionTraces: FunctionTraces,
): boolean {
  const trace = (tcTrace ?? {}) as {
    receiver?: boolean;
    entries?: Entry[];
    enclosing?: string;
    functionKey?: string;
    upTo?: number;
  };
  const site = [...((rest.conditions ?? []) as Json[]).map(String), ...module];
  const place = placeOf(builds, file, site);
  const { decides, unlike } = place;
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
  const scope = typeof rest.scope === "string" ? rest.scope : "";
  if (trace.receiver) {
    const key = trace.functionKey ?? trace.enclosing;
    const recorded = key === undefined ? undefined : functionTraces?.[key];
    if (!recorded) return false;
    let versions = place.versions.get(key!);
    if (!versions) {
      versions = functionVersions(
        selection,
        place,
        { file, scope },
        trace.enclosing!,
        recorded.entries as Entry[],
      );
      place.versions.set(key!, versions);
    }
    return (
      versions.first < (trace.upTo ?? 0) ||
      (!versions.first && !trace.upTo) ||
      methodDiffers(selection, place, versions, link.targetName)
    );
  }
  if (pathDiffers(selection, place, { file, scope }, items)) return true;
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
