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
import { importSelects, type Entry } from "./index-selection.js";
import { inScopeChain, type SelectionFacts } from "./index-selection-facts.js";
import {
  exchanged,
  type Cause,
  type Exchanges,
  type PlaceBuilds,
} from "./index-exchange.js";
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
}

/** The builds of one package: the indexed one and all that places meet. */
interface PackageBuild {
  indexed: Build;
  builds: Build[];
  /** One more for code that can be in the shipped program. */
  shipped: Build[];
}

export interface Builds {
  /** The package a file is in. */
  home: (file: string) => PackageBuilds | undefined;
  /** A package's builds, made when a place first meets it. */
  of: (folder: string) => PackageBuild;
  /** What places ask of these builds, worked out once each (`placeOf`). */
  places: Map<string, Place>;
}

const build = (
  flags: readonly string[],
  unsure: readonly string[] = [],
): Build => {
  const open = new Set(unsure);
  return { flags: new Set(flags), unknown: (flag) => open.has(flag) };
};
/** What the builds of a project share, and how one of a package is made. */
function buildsOf(
  packages: readonly PackageBuilds[],
): (make: (pkg: PackageBuilds) => PackageBuild) => Builds {
  const byFolder = new Map(packages.map((pkg) => [pkg.folder, pkg]));
  const homes = new Map<string, PackageBuilds | undefined>();
  const home = (file: string) => {
    if (!homes.has(file)) homes.set(file, packageOf(packages, file));
    return homes.get(file);
  };
  return (make) => {
    const made = new Map<string, PackageBuild>();
    const of = (folder: string) => {
      let known = made.get(folder);
      if (!known) made.set(folder, (known = make(byFolder.get(folder)!)));
      return known;
    };
    return { home, of, places: new Map() };
  };
}
export const openBuilds = (packages: readonly PackageBuilds[] = []): Builds =>
  buildsOf(packages)(({ flags, units, shipped, unsure }) => ({
    indexed: build(flags),
    builds: units?.map((each) => build(each, unsure)) ?? [build(flags)],
    shipped: shipped?.map((each) => build(each, unsure)) ?? [],
  }));

const FEATURE = /^feature="(.*)"$/;
/** The conditions rustc itself sets. */
const BUILT_IN =
  /^(?:test|doc|doctest|unix|windows|miri|proc_macro|panic|debug_assertions|overflow_checks|ub_checks|contract_checks|relocation_model|fmt_debug|sanitize|sanitizer_cfi_\w+|target_\w+)(?:=|$)/;

const featuresOf = (flags: readonly string[] = []) =>
  flags.flatMap((flag) => FEATURE.exec(flag)?.[1] ?? []);
type Features = ReadonlyMap<PackageBuilds | undefined, ReadonlySet<string>>;

/**
 * The builds of a run with more features on, as code of a file sees them
 * that asks for some. For each way to turn the code on they have the default
 * features, those of that way and what Cargo turns on with them, and any
 * others besides: one that is neither on nor ruled out is unknown. Undefined
 * when there are too many ways, or none is known.
 */
export function narrowBuilds(
  base: readonly PackageBuilds[],
  on: readonly PackageBuilds[],
): (file: string, conditions: readonly string[]) => Builds[] | undefined {
  const open = buildsOf(on);
  const byName = new Map(on.map((pkg) => [pkg.name, pkg]));
  const defaults = new Map(base.map(({ folder, flags }) => [folder, flags]));
  /** What these features turn on that is not on already. */
  const turnedOn = (
    asked: readonly (readonly [PackageBuilds, string])[],
    already?: Features,
  ): Features => {
    const enabled = new Map<PackageBuilds | undefined, Set<string>>();
    const left = [...asked];
    for (let next = left.pop(); next; next = left.pop()) {
      const [pkg, name] = next;
      if (already?.get(pkg)?.has(name) || enabled.get(pkg)?.has(name)) continue;
      enabled.set(pkg, (enabled.get(pkg) ?? new Set<string>()).add(name));
      for (const each of pkg.features?.[name] ?? []) {
        const [dep, feature] = each.split("/");
        const other = feature ? byName.get(dep!.replace(/\?$/, "")) : pkg;
        if (other) left.push([other, feature ?? each]);
      }
    }
    return enabled;
  };
  const byDefault = (pkg: PackageBuilds) =>
    featuresOf(defaults.get(pkg.folder)).map((name) => [pkg, name] as const);
  const started = turnedOn(on.flatMap(byDefault));
  const narrow = (
    home: PackageBuilds | undefined,
    way: ReadonlyMap<string, boolean>,
  ): Builds[] => {
    const wants: string[] = [];
    const without = new Set<string>();
    for (const [part, value] of way) {
      const name = FEATURE.exec(part)?.[1];
      if (name !== undefined) {
        if (value) wants.push(name);
        else without.add(name);
        continue;
      }
      // Another platform's way.
      if (
        part !== "test" &&
        !part.includes("?") &&
        !!home?.flags.includes(part) !== value
      )
        return [];
    }
    const ruledOut = (some: Features) =>
      [...without].some((name) => some.get(home)?.has(name));
    let first = started;
    if (home && ruledOut(first))
      first = new Map(first).set(
        home,
        turnedOn(
          byDefault(home).filter((each) => !ruledOut(turnedOn([each]))),
        ).get(home) ?? new Set(),
      );
    const more = turnedOn(
      home ? wants.map((name) => [home, name] as const) : [],
      first,
    );
    if (ruledOut(more)) return [];
    return [
      open((pkg) => {
        const has = (name: string) =>
          !!first.get(pkg)?.has(name) || !!more.get(pkg)?.has(name);
        const every = featuresOf(pkg.flags).every(has);
        // What a build script prints is known for the features it ran with.
        const others = pkg.flags.filter(
          (flag) =>
            !FEATURE.test(flag) && (every || !pkg.printed?.includes(flag)),
        );
        const flags = new Set([
          ...others,
          ...Object.keys(pkg.features ?? {})
            .filter(has)
            .map((name) => `feature=${JSON.stringify(name)}`),
        ]);
        const unknown = (flag: string) => {
          const name = FEATURE.exec(flag)?.[1];
          if (name !== undefined)
            return !has(name) && !(pkg === home && without.has(name));
          return every
            ? !!pkg.unsure?.includes(flag)
            : !!pkg.printed && !flags.has(flag) && !BUILT_IN.test(flag);
        };
        return {
          indexed: build(pkg.flags),
          builds: [{ flags, unknown }],
          shipped: [],
        };
      }),
    ];
  };
  const made = new Map<string, Builds[] | undefined>();
  return (file, conditions) => {
    const home = packageOf(on, file);
    const key = JSON.stringify([home?.folder, conditions]);
    if (!made.has(key)) {
      const ways = alternatives(conditions)?.flatMap((way) =>
        narrow(home, way),
      );
      made.set(key, ways?.length ? ways : undefined);
    }
    return made.get(key);
  };
}

const nothing: Build = {
  flags: new Set(),
  unknown: (flag) => flag !== "test",
};
const UNKNOWN = { indexed: nothing, builds: [nothing], shipped: [] };

/** Whether conditions decide between the builds a place is in. */
function placeIn(
  all: Builds,
  file: string,
  conditions: readonly string[],
): Place {
  const home = all.home(file);
  const of = (pkg: typeof home) => (pkg ? all.of(pkg.folder) : UNKNOWN);
  const value = (each: readonly string[], build: Build, test: boolean) =>
    valueOf(each, build.flags, test, build.unknown);
  // Never built without dev-dependencies.
  const tests =
    !!home?.dev.some((folder) => file.startsWith(`${folder}/`)) ||
    of(home).builds.every((each) => value(conditions, each, false) === false);
  /** The builds a place meets those of the item's package in. */
  const met = (where: string) => {
    const there = all.home(where);
    const { builds, shipped } = of(there);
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
  // What the place itself needs holds wherever the place is.
  const beside = (written: readonly string[], there: typeof home) =>
    there === home
      ? written.filter((each) => !conditions.includes(each))
      : written;
  const decides = (written: readonly string[], where: string): boolean => {
    const there = all.home(where);
    const theirs = beside(written, there);
    if (!theirs.length) return false;
    const { indexed } = of(there);
    // What rust-analyzer read: every feature some unit has, and `test`.
    const seen = new Set([value(theirs, indexed, true)]);
    for (const { build, test } of met(where))
      seen.add(value(theirs, build, test));
    return seen.size > 1;
  };
  const swaps = ({ gone, comes, apart, file }: Cause): boolean => {
    const there = all.home(file);
    const [one, other] = [beside(gone, there), beside(comes, there)];
    const { indexed } = of(there);
    // The index has the one; if that is always there, it can only be hidden,
    // by another that the index lacks.
    const before = value(one, indexed, true);
    if (before === false) return false;
    if ((apart || !one.length) && value(other, indexed, true) !== false)
      return false;
    return met(file).some(({ build, test }) => {
      const now = value(one, build, test);
      return (
        (!one.length || (now !== true && now !== before)) &&
        value(other, build, test) !== false
      );
    });
  };
  /** Whether a place can be in a build unlike the indexed one. */
  const unlike = (where: string): boolean => {
    const { indexed } = of(all.home(where));
    return met(where).some(
      ({ build, test }) =>
        !test ||
        build.flags.size !== indexed.flags.size ||
        [...build.flags].some((flag) => !indexed.flags.has(flag)),
    );
  };
  return { decides, swaps, swapped: new Map(), unlike };
}

/** One place's builds, worked out once per set of conditions. */
function placeOf(builds: Builds, file: string, site: readonly string[]): Place {
  const home = builds.home(file);
  const dev = home?.dev.find((folder) => file.startsWith(`${folder}/`));
  const key = JSON.stringify([home?.folder, dev, site]);
  let place = builds.places.get(key);
  if (!place) builds.places.set(key, (place = placeIn(builds, file, site)));
  return place;
}

/**
 * Whether what an answer names is there in only some of those builds, or
 * another can be in its place there (index-exchange.ts).
 */
export function differsByBuild(
  selection: SelectionFacts,
  exchanges: Exchanges,
  builds: Builds,
  file: string,
  link: Link,
  rest: Record<string, Json>,
  /** The conditions of the module the file is. */
  module: readonly string[],
  tcTrace: Json | undefined,
  target: string | undefined,
  library: { unit: string; symbol: string } | undefined,
): boolean {
  const trace = (tcTrace ?? {}) as {
    receiver?: boolean;
    entries?: Entry[];
    enclosing?: string;
  };
  const site = [...((rest.conditions ?? []) as Json[]).map(String), ...module];
  const place = placeOf(builds, file, site);
  const { decides, unlike } = place;
  const called = link.targetName
    .replace(/<.*>/, "")
    .split(/::|\./)
    .at(-1)!
    .trim();
  if (
    exchanged(exchanges, place, file, target, library, called, trace.enclosing)
  )
    return true;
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
