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
import type { ContextFile, GraphFile, ToolchainRequest } from "../../types.js";
import type { MacroItems } from "./toolchain-macro-items.js";
import type { RustProbe } from "./toolchain-install.js";
import type { OpenLibrary, RunRoute } from "./toolchain-route.js";
import { removeRun } from "./toolchain-run-folder.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { JoinOutcome } from "./toolchain-join.js";
import type { NestedFolder } from "./toolchain-cache.js";
import {
  joinRoots,
  rootManifests,
  rootRequest,
  rootWorkDir,
  underRoot,
  type RootPart,
} from "./toolchain-roots.js";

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
function nestedPackages(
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

const worthARun = ({ links }: NestedPackage) => links >= WORTH_A_RUN;

const cacheOf = (workDir: string, dir: string) =>
  join(rootWorkDir(workDir, dir), "rust");
/** Whether a run of this folder was ever kept: without one nothing is read. */
function hasKept(workDir: string, dir: string): boolean {
  const cache = cacheOf(workDir, dir);
  return (
    existsSync(cache) &&
    readdirSync(cache).some((name) => /^(?:scip-.*|failed)\.json$/.test(name))
  );
}

/** Why the last run of this folder gave no answers, if its inputs were these. */
function failedRun(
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
async function noteFailedRun(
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
function addAnswers(to: JoinOutcome, from: JoinOutcome): void {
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
const nestedBuilds = (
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

/**
 * The answers of the packages below the root, added to
 * the root's. An index takes the kept runs; a server's background run makes
 * those that wait, one after the other, over one copy of the checkout.
 */
export async function nestedAnswers(
  request: ToolchainRequest,
  projectId: string,
  checkout: {
    root: string;
    files: readonly GraphFile[];
    contextFiles: readonly ContextFile[];
    rust: readonly GraphFile[];
    builds: readonly PackageBuilds[];
    workDir: string;
  },
  joined: JoinOutcome,
  openLibrary: OpenLibrary,
  /** The route itself, for one folder (toolchain-route.ts). */
  route: RunRoute,
) {
  const { root, files, contextFiles, builds } = checkout;
  const contexts = contextFiles.map((file) => ({
    path: file.path,
    text: file.status === "clean" ? file.text : undefined,
  }));
  const folders = nestedPackages(contexts, builds, checkout.rust);
  if (!folders.length) return undefined;
  const state: NestedState = { answered: 0, waiting: [], failed: [], small: 0 };
  const found: PackageBuilds[] = [];
  const items = new Map<string, MacroItems>();
  const answered: string[] = [];
  const nested = {
    checkout: root,
    runs: checkout.workDir,
    files: [...checkout.rust, ...contexts].filter(
      (file): file is GraphFile => typeof file.text === "string",
    ),
    copy: {} as NestedFolder["copy"],
  };
  const others = folders.map(({ package: { dir } }) => dir);
  try {
    for (const { package: folder, files: own } of folders) {
      const { dir } = folder;
      request.signal?.throwIfAborted();
      if (!worthARun(folder)) {
        state.small++;
        continue;
      }
      if (!request.rustNested && !hasKept(request.workDir, dir)) {
        state.waiting.push(folder);
        continue;
      }
      const once = async (cacheOnly: boolean) => {
        let part: RootPart | undefined;
        let pending: string | undefined;
        let failure: { reason: string; key?: string } | undefined;
        const sub = rootRequest(request, dir, (note) => {
          const { status, reason, key } = note as Record<string, unknown>;
          if (status === "unavailable")
            failure = {
              reason: String(reason),
              ...(typeof key === "string" ? { key } : {}),
            };
        });
        const { rustRefresh: _refresh, ...plain } = sub;
        void _refresh;
        const paths = new Set(own.map((file) => file.path));
        await route(
          plain,
          projectId,
          underRoot(
            files.filter((file) => paths.has(file.path)),
            dir,
          ),
          underRoot(contextFiles, dir),
          openLibrary,
          {},
          {
            cacheOnly,
            onPending: (key) => (pending = key),
            probe: undefined,
            onProbe: () => {},
            collect: (collected) => (part = collected),
            nested: {
              ...nested,
              dir,
              others: others.filter((other) => other !== dir),
            },
          },
        );
        return { part, pending, failure } as {
          part?: RootPart;
          pending?: string;
          failure?: { reason: string; key?: string };
        };
      };
      let result = await once(true);
      const before = failedRun(request.workDir, dir, result.pending);
      if (result.pending && before === undefined && request.rustNested) {
        const { pending } = result;
        result = await once(false);
        const reason = result.part?.partial[0] ?? result.failure?.reason;
        if (reason !== undefined)
          await noteFailedRun(request.workDir, dir, pending, reason);
      }
      const { part, pending, failure } = result;
      if (part && !part.partial.length) {
        const joint = joinRoots(
          projectId,
          [dir],
          [{ ...part, dir, covers: [dir] }],
          [],
          own,
          await openLibrary((part.probe as unknown as RustProbe).sysroot),
          joined.declared,
        );
        addAnswers(joined, joint.answers);
        for (const [path, each] of joint.items) items.set(path, each);
        found.push(...nestedBuilds(dir, part.builds ?? []));
        answered.push(dir);
        state.answered++;
      } else if (pending && before === undefined) state.waiting.push(folder);
      else
        state.failed.push({
          dir,
          reason: before ?? part?.partial[0] ?? failure?.reason ?? "no answer",
        });
    }
  } finally {
    // Also when an edit ends it. After a hard kill the next run removes it.
    if (nested.copy.made) await removeRun(nested.copy.made);
  }
  return {
    state,
    builds: found,
    items,
    folderOf: (path: string) =>
      answered.find((dir) => path.startsWith(`${dir}/`)),
  };
}
