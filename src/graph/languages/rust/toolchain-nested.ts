// SPDX-License-Identifier: MIT
/**
 * Packages and workspaces below the checkout's root that the root's own does
 * not count as its: examples with a workspace of their own, fuzz targets.
 * Each needs a rust-analyzer run by itself, which only a server's background
 * run makes (rust-second-run.ts); an index takes what such a run has kept.
 * One folder is run, joined and let go before the next.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { GraphFile } from "../../types.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { JoinOutcome } from "./toolchain-join.js";
import type { NestedFolder } from "./toolchain-cache.js";
import { rootManifests, rootWorkDir } from "./toolchain-roots.js";

/** Fewer links than this do not make a run worth its minutes. */
const WORTH_A_RUN = 200;

export interface NestedPackage {
  dir: string;
  /** What its files have to ask rust-analyzer. */
  links: number;
}
/** What the graph says of them (command-toolchain.ts). */
export interface NestedState {
  /** Folders whose answers are in the graph. */
  answered: number;
  /** The next background run makes these, the first one first. */
  waiting: NestedPackage[];
  /** Not tried again until what it reads changes. */
  failed: { dir: string; reason: string }[];
  /** Folders with too little in them for a run. */
  small: number;
}

const inside = (path: string, dir: string) =>
  dir === "" || path === dir || path.startsWith(`${dir}/`);

/** The folders, those with most to ask first, and the files of each. */
export function nestedPackages(
  contexts: readonly { path: string; text?: string | undefined }[],
  /** The packages of the root's run. */
  builds: readonly Pick<PackageBuilds, "folder">[],
  rust: readonly GraphFile[],
): { package: NestedPackage; files: GraphFile[] }[] {
  const own = new Set(builds.map(({ folder }) => folder));
  const folder = (path: string) => posix.dirname(path).replace(/^\.$/, "");
  const dirs = rootManifests(
    contexts.filter(
      ({ path }) =>
        posix.basename(path) !== "Cargo.toml" ||
        (folder(path) !== "" && !own.has(folder(path))),
    ),
  );
  const deepest = (path: string, among: Iterable<string>) =>
    [...among]
      .filter((dir) => inside(path, dir))
      .reduce((a, b) => (b.length > a.length ? b : a), "");
  const filesOf = new Map<string, GraphFile[]>(dirs.map((dir) => [dir, []]));
  for (const file of rust) {
    const dir = deepest(file.path, dirs);
    // A package of the root's can lie in such a folder.
    if (dir !== "" && deepest(file.path, own).length < dir.length)
      filesOf.get(dir)!.push(file);
  }
  return [...filesOf]
    .map(([dir, files]) => ({
      package: {
        dir,
        links: files.reduce(
          (sum, { result }) =>
            sum + result.links.filter(({ kind }) => kind !== "contains").length,
          0,
        ),
      },
      files,
    }))
    .sort(
      (a, b) =>
        b.package.links - a.package.links ||
        (a.package.dir < b.package.dir ? -1 : 1),
    );
}

/** The Cargo configurations of the checkout that a folder in it reads too. */
export const configsAbove = ({ dir, files }: NestedFolder): string[] =>
  files
    .filter(({ path }) => {
      const [, at] = /^(.*?)\/?\.cargo\/config(?:\.toml)?$/.exec(path) ?? [];
      return at !== undefined && at !== dir && inside(dir, at);
    })
    .map(({ path, text }) => `${path}\0${text}`)
    .sort();

export const worthARun = ({ links }: NestedPackage) => links >= WORTH_A_RUN;

const cacheOf = (workDir: string, dir: string) =>
  join(rootWorkDir(workDir, dir), "rust");
/** Whether a run of this folder was ever kept: without one nothing is read. */
export function hasKept(workDir: string, dir: string): boolean {
  const cache = cacheOf(workDir, dir);
  return (
    existsSync(cache) &&
    readdirSync(cache).some((name) => /^(?:scip-.*|failed)\.json$/.test(name))
  );
}

/** Why the last run of this folder gave no answers, if its inputs were these. */
export function failedRun(
  workDir: string,
  dir: string,
  key: string | undefined,
): string | undefined {
  try {
    const last = JSON.parse(
      readFileSync(join(cacheOf(workDir, dir), "failed.json"), "utf8"),
    ) as { key: string; reason: string };
    return key !== undefined && last.key === key ? last.reason : undefined;
  } catch {
    return undefined;
  }
}
export async function noteFailedRun(
  workDir: string,
  dir: string,
  key: string,
  reason: string,
): Promise<void> {
  await mkdir(cacheOf(workDir, dir), { recursive: true, mode: 0o700 });
  await writeFile(
    join(cacheOf(workDir, dir), "failed.json"),
    JSON.stringify({ key, reason }),
    { mode: 0o600 },
  );
}

/** Adds what the join of a folder's run gave: no other run has its files. */
export function addAnswers(to: JoinOutcome, from: JoinOutcome): void {
  const add = <K, V>(all: Map<K, V>, more: ReadonlyMap<K, V>) => {
    for (const [key, value] of more) if (!all.has(key)) all.set(key, value);
  };
  add(to.answers, from.answers);
  add(to.localAnswers, from.localAnswers);
  add(to.libraryAnswers, from.libraryAnswers);
  add(to.traces, from.traces);
  add(to.functionTraces, from.functionTraces);
  add(to.switchedOff, from.switchedOff);
  for (const [why, count] of Object.entries(from.counts))
    to.counts[why] = (to.counts[why] ?? 0) + count;
}

/** The builds of a folder's own packages, by their folders in the checkout. */
export const nestedBuilds = (
  dir: string,
  builds: readonly PackageBuilds[],
): PackageBuilds[] => {
  const at = (path: string) => posix.join(dir, path).replace(/^\.$/, "");
  const named = (of: Record<string, string> | undefined) =>
    of &&
    Object.fromEntries(
      Object.entries(of).map(([name, folder]) => [name, at(folder)]),
    );
  return builds
    .filter(({ folder }) => inside(at(folder), dir))
    .map((pkg) => ({
      ...pkg,
      folder: at(pkg.folder),
      off: pkg.off.map(at),
      on: pkg.on.map(at),
      dev: pkg.dev.map(at),
      ...(pkg.crates ? { crates: named(pkg.crates)! } : {}),
      ...(pkg.asks ? { asks: named(pkg.asks)! } : {}),
      ...(pkg.tests
        ? {
            tests: Object.fromEntries(
              Object.entries(pkg.tests).map(([folder, on]) => [at(folder), on]),
            ),
          }
        : {}),
    }));
};
