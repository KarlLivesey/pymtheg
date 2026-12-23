// SPDX-License-Identifier: MIT
/**
 * Code that waits for a feature. The route's first run has default features,
 * so code behind another one has no answer. That code says itself which
 * features it waits for; code that also needs another platform does not
 * count.
 */
import type { GraphFile } from "../../types.js";
import { holds, wantedFeatures } from "./cfg.js";
import { moduleFiles, packageOf } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

/** One package of the project with links in code its features switch off. */
export interface WaitingPackage {
  /** Its folder in the checkout. */
  folder: string;
  links: number;
  /** The features that code names, with the links that name each. */
  features: Record<string, number>;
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

/** What links in code that waits for a feature are told after a run. */
export const whyOff = (
  second: { state?: unknown; reason?: unknown } | undefined,
): string | undefined =>
  !second
    ? '"rustAllFeatures": true under graph answers it'
    : second.state === "pending"
      ? "waits for the toolchain's second run, which `pymtheg graph index` makes"
      : second.state === "used"
        ? undefined
        : `the toolchain's second run gave no answer: ${String(second.reason)}`;
