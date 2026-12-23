// SPDX-License-Identifier: MIT
/**
 * Which features the route's second run turns on. The first run has default
 * features, so code behind another feature has no answer. That code says
 * itself which features it waits for, and Cargo's metadata says what they
 * bring in, before anything is built. A package of the project is taken when
 * enough of its links wait and its features bring few packages; the links of
 * one that is left out say why.
 */
import { dirname, relative, sep } from "node:path";
import { runProcess } from "../../../backends/process.js";
import type { GraphFile } from "../../types.js";
import { holds, wantedFeatures } from "./cfg.js";
import type { Metadata } from "./toolchain-cargo.js";
import type { RunOptions } from "./toolchain-cargo-run.js";
import { cancelled, firstLine } from "./toolchain-install.js";
import { moduleFiles, packageOf } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

/**
 * A second run loads a package and all it depends on again, so its cost has
 * little to do with how many links wait. About half of them have an answer
 * from the source alone. Measured on ten projects: packages with 250 to
 * 4,200 such links gained answers for 15 to 65 processor seconds per 1,000,
 * and a project of 25 packages with a few dozen at most for 880.
 */
const LEAST_LINKS = 200;
/**
 * New packages are built and loaded for these links alone. There, one
 * package's features brought 257 for 215 links and doubled the run; every
 * other brought at most 30, for at least 4 links each.
 */
const LINKS_PER_NEW_PACKAGE = 2;

/** One package of the project with links in code its features switch off. */
export interface WaitingPackage {
  /** Its folder in the checkout. */
  folder: string;
  links: number;
  /** The features that code names, with the links that name each. */
  features: Record<string, number>;
}

/** What the choice is made from. */
export interface WaitingCode {
  waiting: readonly WaitingPackage[];
  rust: readonly Pick<GraphFile, "path" | "result">[];
  /** How the first run built each package. */
  builds: readonly PackageBuilds[];
}

export interface FeatureChoice {
  /** What Cargo is given. */
  args: string[];
  /** The packages taken, by folder, with the features turned on. */
  taken: { folder: string; name: string; features: string[] }[];
  /** Why a package, or some features of one, are left out. */
  left: { folder: string; features: string[]; why: string }[];
}

/** The conditions of the code each link is in, as the parser recorded them. */
function linkConditions({ result }: Pick<GraphFile, "result">) {
  const contexts =
    (
      result.data as
        | { attributeContexts?: { sourceConditions?: string[] }[] }
        | undefined
    )?.attributeContexts ?? [];
  return result.links
    .filter(({ kind }) => kind !== "contains")
    .map((link) => ({
      link,
      conditions:
        contexts[
          (link.data as { attributeContext?: number } | undefined)
            ?.attributeContext ?? -1
        ]?.sourceConditions ?? [],
    }));
}

/** Whether code under these conditions is off in a package's tests too. */
function isOff(conditions: readonly string[], flags: ReadonlySet<string>) {
  const plain = new Set(flags);
  plain.delete("test");
  return [plain, new Set(plain).add("test")].every((set) =>
    conditions.some((condition) => holds(condition, set) === false),
  );
}

/**
 * The files the first run left out or built without: rust-analyzer indexes
 * a target even when it needs a feature that is off. A file that a target
 * which is built has too is not off.
 */
export const offFiles = (
  conditions: ReadonlyMap<string, string[]>,
  rust: readonly GraphFile[],
  unindexed: readonly GraphFile[],
  builds: readonly PackageBuilds[],
): Map<string, string[]> => {
  const left = new Set(unindexed.map(({ path }) => path));
  const built = moduleFiles(
    builds.flatMap(({ on }) => on),
    new Map(rust.map((file) => [file.path, file])),
  );
  return new Map(
    [...conditions].filter(
      ([path, own]) =>
        left.has(path) ||
        (!built.has(path) &&
          isOff(own, new Set(packageOf(builds, path)?.flags ?? own))),
    ),
  );
};

const named = (features: Iterable<string>) =>
  [...features].map((name) => `feature=${JSON.stringify(name)}`);

/**
 * The packages with links in code that is off and that a feature turns on.
 * Code that also needs another platform stays off and is not counted.
 */
export function waitingPackages(
  rust: readonly GraphFile[],
  builds: readonly PackageBuilds[],
  /** The conditions a file is compiled under, if it has any. */
  fileConditions: ReadonlyMap<string, readonly string[]>,
): WaitingPackage[] {
  const waiting = new Map<string, WaitingPackage>();
  for (const file of rust) {
    const pkg = packageOf(builds, file.path);
    if (!pkg || file.result.status === "failed") continue;
    const flags = new Set(pkg.flags);
    const outer = fileConditions.get(file.path) ?? [];
    for (const { conditions } of linkConditions(file)) {
      const all = [...outer, ...conditions];
      if (!all.length || !isOff(all, flags)) continue;
      const wants = new Set(
        all
          .filter((condition) => holds(condition, flags) === false)
          .flatMap((condition) => wantedFeatures(condition))
          .filter((name) => !flags.has(named([name])[0]!)),
      );
      if (!wants.size || isOff(all, new Set([...flags, ...named(wants)])))
        continue;
      let entry = waiting.get(pkg.folder);
      if (!entry) {
        entry = { folder: pkg.folder, links: 0, features: {} };
        waiting.set(pkg.folder, entry);
      }
      entry.links++;
      for (const name of wants)
        entry.features[name] = (entry.features[name] ?? 0) + 1;
    }
  }
  return [...waiting.values()].sort((a, b) => (a.folder < b.folder ? -1 : 1));
}

/** Why links that wait for a feature have no answer yet, by package. */
export interface OffReason {
  folder: string;
  /** For links that wait for one of these only. */
  features?: string[];
  why: string;
}

/** What to tell of each package's waiting links after a second run, or none. */
export function offReasons(
  waiting: readonly WaitingPackage[],
  second: { state?: unknown; reason?: unknown; left?: unknown } | undefined,
  /** The setting turns the second run off. */
  never: boolean,
): OffReason[] {
  const answers = '"rustAllFeatures": true under graph answers it';
  const left = (second?.left ?? []) as FeatureChoice["left"];
  if (second?.state === "used" || second?.state === "none")
    return left.map(({ why, ...where }) => ({
      ...where,
      why: `left out, ${why}; ${answers}`,
    }));
  const why =
    second?.state === "pending"
      ? "waits for the toolchain's second run, which `pymtheg graph index` makes"
      : second
        ? `the toolchain's second run gave no answer: ${String(second.reason)}`
        : answers;
  // Not counted without the first run's own build.
  if (second || never || !waiting.length) return [{ folder: "", why }];
  return waiting.map(({ folder, links }) => ({
    folder,
    why: `left out, ${tooFew(links)}; ${answers}`,
  }));
}

/** The condition that has these links wait, and why it stands. */
export function offReason(
  reasons: readonly OffReason[],
  file: string,
  conditions: readonly string[],
): string | undefined {
  const own = packageOf(reasons, file)?.folder;
  for (const condition of conditions) {
    const wants = wantedFeatures(condition);
    const reason =
      wants.length &&
      reasons.find(
        ({ folder, features }) =>
          folder === own &&
          (!features || features.some((name) => wants.includes(name))),
      );
    if (reason) return `${condition}; ${reason.why}`;
  }
  return undefined;
}

/** Whether a second run is worth its cost for any of them. */
export const enoughWaits = (waiting: readonly WaitingPackage[]) =>
  waiting.some(({ links }) => links >= LEAST_LINKS);

const tooFew = (links: number) =>
  `only ${links} link${links === 1 ? "" : "s"} there wait${links === 1 ? "s" : ""} for a feature`;

/**
 * Asks Cargo, which builds nothing for it, what the waiting packages'
 * features bring in and whether it can turn them on together from the
 * lockfile and the packages already downloaded.
 */
export async function chooseFeatures(
  cargo: string,
  options: RunOptions,
  run: {
    project: string;
    buildFor: string;
    /** The project has a lockfile, which must not change for a feature. */
    locked: boolean;
  } & WaitingCode,
): Promise<FeatureChoice> {
  const { project, waiting } = run;
  const metadata = async (features: readonly string[], locked: boolean) => {
    const result = await runProcess(
      cargo,
      [
        ...["metadata", "--format-version", "1", "--offline"],
        ...(locked ? ["--locked"] : []),
        ...["--filter-platform", run.buildFor],
        ...(features.length ? ["--features", features.join(",")] : []),
      ],
      options(),
    );
    cancelled(result);
    if (result.kind !== "exited" || result.code !== 0) return firstLine(result);
    return JSON.parse(result.stdout) as Metadata;
  };
  const choice: FeatureChoice = { args: [], taken: [], left: [] };
  // A lockfile that is behind already is not held against a feature.
  let locked = run.locked;
  let base = await metadata([], locked);
  if (typeof base === "string" && locked)
    base = await metadata([], (locked = false));
  if (typeof base === "string") return choice;
  const members = new Map(
    base.packages
      .filter(({ id }) => base.workspace_members.includes(id))
      .map((pkg) => [
        relative(project, dirname(pkg.manifest_path ?? ""))
          .split(sep)
          .join("/"),
        pkg,
      ]),
  );
  const ids = (from: Metadata) =>
    new Set(from.resolve?.nodes.map(({ id }) => id));
  const before = ids(base);
  const asArguments = (name: string, features: readonly string[]) =>
    features.map((feature) => `${name}/${feature}`);
  const taken: (FeatureChoice["taken"][number] & { links: number })[] = [];
  for (const { folder, links, features } of waiting) {
    const pkg = members.get(folder);
    const known = Object.keys(features)
      .filter((name) => pkg?.features && Object.hasOwn(pkg.features, name))
      .sort((a, b) => features[b]! - features[a]! || (a < b ? -1 : 1));
    const leave = (some: readonly string[], why: string) =>
      choice.left.push({ folder, features: [...some], why });
    if (links < LEAST_LINKS || !pkg || !known.length) {
      leave(
        Object.keys(features),
        pkg && known.length ? tooFew(links) : "Cargo knows no such feature",
      );
      continue;
    }
    const { name } = pkg;
    let some = known;
    let with_ = await metadata(asArguments(name, some), locked);
    if (typeof with_ === "string") {
      // One of them does: the others go on.
      some = [];
      for (const feature of known) {
        const more = await metadata(
          asArguments(name, [...some, feature]),
          locked,
        );
        if (typeof more === "string")
          leave([feature], `Cargo cannot turn it on here: ${more}`);
        else {
          some.push(feature);
          with_ = more;
        }
      }
      if (typeof with_ === "string") continue;
    }
    for (const feature of refusedTogether(run, folder, some)) {
      some = some.filter((each) => each !== feature);
      leave([feature], "the code refuses it together with the others");
    }
    if (!some.length) continue;
    const added = [...ids(with_)].filter((id) => !before.has(id)).length;
    if (links < added * LINKS_PER_NEW_PACKAGE)
      leave(
        some,
        `its features bring ${added} more packages for ${links} links`,
      );
    else taken.push({ folder, name, features: some.sort(), links });
  }
  const all = () =>
    taken.flatMap(({ name, features }) => asArguments(name, features));
  taken.sort((a, b) => b.links - a.links);
  for (let why; taken.length > 1; ) {
    why = await metadata(all(), locked);
    if (typeof why !== "string") break;
    const last = taken.pop()!;
    choice.left.push({
      folder: last.folder,
      features: last.features,
      why: `Cargo cannot turn it on with the others: ${why}`,
    });
  }
  // One that is left out by itself can come with another package's.
  const together =
    taken.length && choice.left.length ? await metadata(all(), locked) : "";
  if (typeof together !== "string") {
    const on = new Map(
      together.resolve?.nodes.map(({ id, features = [] }) => [id, features]),
    );
    choice.left = choice.left.flatMap(({ folder, features, why }) => {
      const here = on.get(members.get(folder)?.id ?? "") ?? [];
      const off = features.filter((name) => !here.includes(name));
      return off.length ? [{ folder, features: off, why }] : [];
    });
  }
  choice.args = taken.length ? ["--features", all().join(",")] : [];
  choice.taken = taken.map(({ folder, name, features }) => ({
    folder,
    name,
    features,
  }));
  return choice;
}

/**
 * Features a package's own code refuses: each stands in the condition of a
 * `compile_error!` that is compiled with all of them on and not without.
 */
function refusedTogether(
  { rust, builds }: WaitingCode,
  folder: string,
  features: readonly string[],
): string[] {
  const flags = builds.find((pkg) => pkg.folder === folder)?.flags ?? [];
  const refusals = rust
    .filter(({ path }) => packageOf(builds, path)?.folder === folder)
    .flatMap(linkConditions)
    .filter(
      ({ link, conditions }) =>
        conditions.length &&
        /(^|::)compile_error!?$/.test(link.targetName) &&
        isOff(conditions, new Set(flags)),
    );
  const refused: string[] = [];
  let left = [...features];
  for (const { conditions } of refusals) {
    while (!isOff(conditions, new Set([...flags, ...named(left)]))) {
      const wants = new Set(conditions.flatMap((c) => wantedFeatures(c)));
      // The one fewest links wait for (they come in that order).
      const drop = left.findLast((name) => wants.has(name));
      if (drop === undefined) break;
      refused.push(drop);
      left = left.filter((name) => name !== drop);
    }
  }
  return refused;
}
