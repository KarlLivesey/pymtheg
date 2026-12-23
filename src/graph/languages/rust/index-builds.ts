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
  /** By function of the file asked last, where its trace meets another version. */
  versions: Map<string, FunctionVersions>;
  file: string;
}

/** The builds of one package: the indexed one and all that places meet. */
interface PackageBuild {
  indexed: Build;
  builds: Build[];
  /** One more for code that can be in the shipped program. */
  shipped: Build[];
}

export interface Builds {
  /** The project's crates, as a path names them; unknown without a build. */
  crates: ReadonlySet<string>;
  packages: readonly {
    folder: string;
    /** Folders with only tests, benches and examples. */
    dev: readonly string[];
  }[];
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
  const shared = {
    crates: new Set(
      packages.flatMap(({ name }) => (name ? [name.replaceAll("-", "_")] : [])),
    ),
    packages: packages.map(({ folder, dev }) => ({ folder, dev })),
  };
  return (make) => {
    const made = new Map<string, PackageBuild>();
    const of = (folder: string) => {
      let known = made.get(folder);
      if (!known) made.set(folder, (known = make(byFolder.get(folder)!)));
      return known;
    };
    return { ...shared, of, places: new Map() };
  };
}
export const openBuilds = (packages: readonly PackageBuilds[] = []): Builds =>
  buildsOf(packages)(({ flags, units, shipped, unsure }) => ({
    indexed: build(flags),
    builds: units?.map((each) => build(each, unsure)) ?? [build(flags)],
    shipped: shipped?.map((each) => build(each, unsure)) ?? [],
  }));

const FEATURE = /^feature="(.*)"$/;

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
        const before = new Set(defaults.get(pkg.folder));
        // What a build script prints for other features is not known.
        const printed = pkg.flags.filter((flag) => !FEATURE.test(flag));
        const every = featuresOf(pkg.flags).every(has);
        const same = (flag: string) => every || before.has(flag);
        const flags = new Set([
          ...printed.filter(same),
          ...(pkg.features ? Object.keys(pkg.features) : [])
            .filter(has)
            .map((name) => `feature=${JSON.stringify(name)}`),
        ]);
        const unsure = new Set([
          ...printed.filter((flag) => !same(flag)),
          ...(every
            ? []
            : [...before].filter((flag) => !pkg.flags.includes(flag))),
          ...(pkg.unsure ?? []),
        ]);
        const unknown = (flag: string) => {
          const name = FEATURE.exec(flag)?.[1];
          return name === undefined
            ? unsure.has(flag)
            : !has(name) && !(pkg === home && without.has(name));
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
  const home = packageOf(all.packages, file);
  const of = (pkg: typeof home) => (pkg ? all.of(pkg.folder) : UNKNOWN);
  const value = (each: readonly string[], build: Build, test: boolean) =>
    valueOf(each, build.flags, test, build.unknown);
  // Never built without dev-dependencies.
  const tests =
    !!home?.dev.some((folder) => file.startsWith(`${folder}/`)) ||
    of(home).builds.every((each) => value(conditions, each, false) === false);
  /** The builds a place meets those of the item's package in. */
  const met = (where: string) => {
    const there = packageOf(all.packages, where);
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
  const decides = (written: readonly string[], where: string): boolean => {
    const there = packageOf(all.packages, where);
    // What the place itself needs holds wherever the place is.
    const theirs =
      there === home
        ? written.filter((each) => !conditions.includes(each))
        : written;
    if (!theirs.length) return false;
    const { indexed } = of(there);
    // What rust-analyzer read: every feature some unit has, and `test`.
    const seen = new Set([value(theirs, indexed, true)]);
    for (const { build, test } of met(where))
      seen.add(value(theirs, build, test));
    return seen.size > 1;
  };
  const elsewhere = (written: readonly string[], where: string): boolean => {
    const there = packageOf(all.packages, where);
    const { indexed } = of(there);
    return (
      value(written, indexed, true) === false &&
      met(where).some(
        ({ build, test }) => value(written, build, test) !== false,
      )
    );
  };
  /** Whether a place can be in a build unlike the indexed one. */
  const unlike = (where: string): boolean => {
    const { indexed } = of(packageOf(all.packages, where));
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
  return { decides, elsewhere, local, unlike, versions, file };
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
    if (place.file !== file) place.versions.clear();
    place.file = file;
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
  const written =
    typeof rest.pathSyntax === "string" ? rest.pathSyntax : link.targetName;
  if (pathDiffers(selection, place, { file, scope }, items, written))
    return true;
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
