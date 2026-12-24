// SPDX-License-Identifier: MIT
/**
 * What more is asked than index-builds.ts asks, which goes first and is asked
 * for itself: which versions of an item take turns in the builds of a place
 * (for index-exchange.ts), and what the builds between the default run and one
 * with every feature on would answer. Both can only withhold an answer.
 */
import {
  build,
  openBuilds,
  placeIn,
  type FindPackage,
  UNKNOWN,
} from "./index-builds.js";
import { alternatives } from "./cfg.js";
import type { Cause, PlaceBuilds } from "./index-exchange.js";
import { packageOf } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

/** The builds of a place, worked out once for each set of conditions. */
export type Places = (
  file: string,
  site: readonly string[],
) => PlaceBuilds & ReturnType<typeof placeIn>;

/** The package each file is in, looked up once. */
function foldersOf(packages: readonly PackageBuilds[]) {
  const known = new Map<string, PackageBuilds | undefined>();
  return (file: string) => {
    if (!known.has(file)) known.set(file, packageOf(packages, file));
    return known.get(file);
  };
}
type Made = NonNullable<ReturnType<FindPackage>>;

/** Places whose packages have these builds, made when one first meets them. */
function placesOf(
  folders: (file: string) => PackageBuilds | undefined,
  make: (pkg: PackageBuilds) => Made,
): Places {
  const made = new Map<PackageBuilds, Made>();
  const find: FindPackage = (file) => {
    const pkg = folders(file);
    if (!pkg) return undefined;
    const known = made.get(pkg) ?? make(pkg);
    made.set(pkg, known);
    return known;
  };
  const places = new Map<string, ReturnType<Places>>();
  const numbers = new Map<readonly string[], number>();
  const numberOf = (list: readonly string[]) => {
    const number = numbers.get(list) ?? numbers.size;
    numbers.set(list, number);
    return number;
  };
  return (file, site) => {
    const home = folders(file);
    const dev = home?.dev.find((folder) => file.startsWith(`${folder}/`));
    const key = JSON.stringify([home?.folder, dev, site]);
    let place = places.get(key);
    if (!place) {
      const asked = placeIn(find, file, site);
      place = { ...asked, swaps: swapsIn(find, numberOf, asked) };
      places.set(key, place);
    }
    return place;
  };
}
/** The places of a run, as Cargo builds its packages. */
export const openPlaces = (packages: readonly PackageBuilds[] = []): Places =>
  placesOf(foldersOf(packages), (pkg) => openBuilds([pkg]).packages[0]!);

/** Builds beyond these are asked again each time: 16 verdicts fit a number. */
const BUILDS_KEPT = 14;
/**
 * What lists of conditions are in the builds of a place, worked out when first
 * asked: yes, no or unknown, two bits each. A large project has thousands of
 * lists and of places, so nothing else is kept of them.
 */
function openVerdicts(numberOf: (list: readonly string[]) => number) {
  let known = new Uint32Array(64);
  return (
    list: readonly string[],
    slot: number,
    ask: () => boolean | undefined,
  ): boolean | undefined => {
    if (slot >= BUILDS_KEPT + 2) return ask();
    const id = numberOf(list);
    if (id >= known.length) {
      const larger = new Uint32Array(Math.max(id + 1, 2 * known.length));
      larger.set(known);
      known = larger;
    }
    const verdict = (known[id]! >>> (slot * 2)) & 3;
    if (verdict) return verdict === 3 ? undefined : verdict === 1;
    const is = ask();
    known[id]! |= (is === undefined ? 3 : is ? 1 : 2) << (slot * 2);
    return is;
  };
}
/**
 * Whether some build of a place is without one version and has the other. A
 * place asks its builds once for each list of conditions, not for each cause.
 */
const swapsIn = (
  find: FindPackage,
  numberOf: (list: readonly string[]) => number,
  { met, value, home, conditions }: ReturnType<typeof placeIn>,
) => {
  const packageAt = (file: string) => {
    const there = find(file);
    const { indexed } = there ?? UNKNOWN;
    const builds = met(file);
    const verdict = openVerdicts(numberOf);
    // What the place itself needs holds wherever the place is.
    const beside = (written: readonly string[]) =>
      there === home
        ? written.filter((each) => !conditions.includes(each))
        : written;
    return {
      builds,
      always: (list: readonly string[]) =>
        verdict(list, 0, () => !beside(list).length)!,
      before: (list: readonly string[]) =>
        verdict(list, 1, () => value(beside(list), indexed, true)),
      now: (list: readonly string[], i: number) =>
        verdict(list, i + 2, () => {
          const { build, test } = builds[i]!;
          return value(beside(list), build, test);
        }),
    };
  };
  const packages = new Map<
    ReturnType<FindPackage>,
    ReturnType<typeof packageAt>
  >();
  return ({ gone, comes, apart, file }: Cause): boolean => {
    const there = find(file);
    const known = packages.get(there) ?? packageAt(file);
    packages.set(there, known);
    const { builds, always, before, now } = known;
    // The index has the one; if that is always there, it can only be hidden,
    // by another that the index lacks.
    if (before(gone) === false) return false;
    if ((apart || always(gone)) && before(comes) !== false) return false;
    return builds.some((_, i) => {
      if (!always(gone)) {
        const is = now(gone, i);
        if (is === true || is === before(gone)) return false;
      }
      return now(comes, i) !== false;
    });
  };
};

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
): (file: string, conditions: readonly string[]) => Places[] | undefined {
  const folders = foldersOf(on);
  const byFolder = new Map(on.map((pkg) => [pkg.folder, pkg]));
  // On by default is what every unit of the default run has.
  const defaults = new Map(
    base.map(({ folder, flags, units, shipped = [], built }) => [
      folder,
      flags.filter((flag) =>
        [...(built ?? units ?? []), ...shipped].every((unit) =>
          unit.includes(flag),
        ),
      ),
    ]),
  );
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
        if (feature === undefined) left.push([pkg, each]);
        // `dep?/x` holds only where something else has `dep` on, and what a
        // procedural macro asks is asked of a build of its own.
        const other = pkg.host
          ? undefined
          : byFolder.get(pkg.asks?.[dep!] ?? "?");
        if (feature !== undefined && other) left.push([other, feature]);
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
    /** Whether the code is only ever built for tests. */
    tested: boolean,
  ): Places[] => {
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
      [
        ...(home ? wants.map((name) => [home, name] as const) : []),
        // What its tests' dependencies have on, that code can rely on.
        ...Object.entries((tested && home?.tests) || {}).flatMap(
          ([folder, asked]) => {
            const other = byFolder.get(folder);
            return other ? asked.map((each) => [other, each] as const) : [];
          },
        ),
      ],
      first,
    );
    if (ruledOut(more)) return [];
    return [
      placesOf(folders, (pkg) => {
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
          ...{ folder: pkg.folder, dev: pkg.dev, shipped: [] },
          indexed: build(pkg.flags),
          builds: [{ flags, unknown }],
        };
      }),
    ];
  };
  const made = new Map<string, Places[] | undefined>();
  return (file, conditions) => {
    const home = folders(file);
    const dev = !!home?.dev.some((folder) => file.startsWith(`${folder}/`));
    const key = JSON.stringify([home?.folder, dev, conditions]);
    if (!made.has(key)) {
      const ways = alternatives(conditions)?.flatMap((way) =>
        narrow(home, way, dev || way.get("test") === true),
      );
      made.set(key, ways?.length ? ways : undefined);
    }
    return made.get(key);
  };
}
