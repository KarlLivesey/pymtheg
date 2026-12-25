// SPDX-License-Identifier: MIT
/**
 * Packages and workspaces below the checkout's root that the root's own does
 * not count as its: examples with a workspace of their own, fuzz targets.
 * Each needs a rust-analyzer run by itself, which only a server's background
 * run makes (rust-second-run.ts); an index takes what such a run has kept.
 * One folder is run, joined and let go before the next.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import type { ContextFile, GraphFile, ToolchainRequest } from "../../types.js";
import { withMacroItems, type MacroItems } from "./toolchain-macro-items.js";
import type { RustProbe } from "./toolchain-install.js";
import type { OpenLibrary, RunRoute } from "./toolchain-route.js";
import { removeRun } from "./toolchain-run-folder.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { JoinOutcome } from "./toolchain-join.js";
import { usableMemory, wholeMemory } from "../../usable-memory.js";
import { openBeside, otherFeatures } from "./toolchain-beside.js";
import type { NestedFolder } from "./toolchain-cache.js";
import { fileConditions } from "./toolchain-feature-gates.js";
import { openListing } from "./toolchain-nested-key.js";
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
  /** Not tried again until what it reads changes; one that ran out of memory
   * also once more is free than `had`, in bytes, when it began. With 0 there
   * it is tried again in any case: the fault lay outside the project. */
  failed: { dir: string; reason: string; had?: number }[];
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
  /** The Rust files that the root's run does not hold. */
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

/** What is known of a folder's runs that gave no answers, for some inputs. */
interface Tries {
  key: string;
  reason: string;
  /** How many were broken off: killed, or out of memory. None: it came to its
   * end without answers, and would again. */
  broken: number;
  /** The last ran out of memory: what was free when it began, in bytes. */
  had?: number;
  /** One is at work, or was when its process ended. */
  running?: true;
}
/** The share of the machine that can be free: the system needs the rest. */
const FREE_AT_MOST = 0.9;
/**
 * What has to be free before a run that ran out of memory is tried again:
 * clearly more than it had. Undefined where so much is never free here.
 */
export function enoughAfter(
  had: number,
  whole = wholeMemory(),
): number | undefined {
  const enough = 1.25 * had;
  return enough <= FREE_AT_MOST * whole ? enough : undefined;
}
/** Whether as much is free now. */
export const enoughNow = (had: number, free = usableMemory()): boolean =>
  free >= (enoughAfter(had) ?? Infinity);
const TRIES = 2;
/** The least time that one process of a run may take: a hang backstop. */
const LEAST_LIMIT_MS = 30 * 60_000;
const triesFile = (cache: string) => join(cache, "failed.json");
function triesIn(cache: string): Tries | undefined {
  try {
    return JSON.parse(readFileSync(triesFile(cache), "utf8")) as Tries;
  } catch {
    return undefined;
  }
}
function keepTries(cache: string, tries: Tries | undefined): void {
  if (!tries) return rmSync(triesFile(cache), { force: true });
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  writeFileSync(triesFile(cache), JSON.stringify(tries), { mode: 0o600 });
}
/** Why a folder is not tried again for these inputs. */
const gaveUp = (tries: Tries | undefined, key: string | undefined) =>
  key !== undefined &&
  tries?.key === key &&
  (tries.broken === 0 || tries.broken >= TRIES) &&
  !(tries.had !== undefined && enoughNow(tries.had))
    ? tries.reason
    : undefined;

/**
 * After a pass that was ended: an edit, or its server, takes the run that was
 * at work back; one that ran out of memory counts, and the reason is kept.
 */
export function settleNested(
  workDir: string,
  short?: { reason: string; had: number },
): void {
  const all = join(workDir, "rust-roots");
  if (!existsSync(all)) return;
  for (const name of readdirSync(all)) {
    const cache = join(all, name, "rust");
    const tries = triesIn(cache);
    if (!tries?.running) continue;
    const { running, ...rest } = tries;
    void running;
    if (short) keepTries(cache, { ...rest, ...short });
    else if (rest.broken > 1)
      keepTries(cache, { ...rest, broken: rest.broken - 1 });
    else keepTries(cache, undefined);
  }
}

/** Every folder may be tried again, as if none had been. */
export function forgetTries(workDir: string): void {
  const all = join(workDir, "rust-roots");
  if (!existsSync(all)) return;
  for (const name of readdirSync(all))
    try {
      keepTries(join(all, name, "rust"), undefined);
    } catch {
      // A folder without the right to write says so when it is next tried.
    }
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
    /** What the root's run found that macros write, by file. */
    items: ReadonlyMap<string, MacroItems>;
    builds: readonly PackageBuilds[];
    /** The files that the root's run has read, whose answers are its own. */
    indexed: ReadonlySet<string>;
    /** How long rust-analyzer took for the root. */
    analyzerMs: number;
    configuration: string;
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
  const folders = nestedPackages(
    contexts,
    builds,
    checkout.rust.filter(({ path }) => !checkout.indexed.has(path)),
  );
  if (!folders.length) return undefined;
  const state: NestedState = { answered: 0, waiting: [], failed: [], small: 0 };
  const found: PackageBuilds[] = [];
  const items = new Map<string, MacroItems>();
  const captured = [...checkout.rust, ...contexts].filter(
    (file): file is GraphFile => typeof file.text === "string",
  );
  const nested = {
    checkout: root,
    runs: checkout.workDir,
    files: captured,
    listing: openListing(
      root,
      captured,
      builds.flatMap(({ dev }) => dev),
    ),
    copy: {} as NestedFolder["copy"],
    limitMs: Math.max(LEAST_LIMIT_MS, 10 * checkout.analyzerMs),
  };
  const others = folders.map(({ package: { dir } }) => dir);
  const conditions = fileConditions(checkout.rust, contexts);
  const withItems = checkout.rust.map((file) =>
    withMacroItems(file, checkout.items),
  );
  const configurations: { configuration: string; files: string[] }[] = [];
  const homes = new Map<string, string>();
  // One that was broken off comes last: it does not keep the others waiting.
  const lastOf = (dir: string) =>
    triesIn(cacheOf(request.workDir, dir))?.broken ? 1 : 0;
  folders.sort((a, b) => lastOf(a.package.dir) - lastOf(b.package.dir));
  const look = async (folder: NestedPackage, own: readonly GraphFile[]) => {
    const { dir } = folder;
    request.signal?.throwIfAborted();
    if (!worthARun(folder)) {
      state.small++;
      return;
    }
    if (!request.rustNested && !hasKept(request.workDir, dir)) {
      state.waiting.push(folder);
      return;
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
    const cache = cacheOf(request.workDir, dir);
    const tries = triesIn(cache);
    const before = gaveUp(tries, result.pending);
    if (result.pending && before === undefined && request.rustNested) {
      const { pending: key } = result;
      const broken = tries?.key === key ? tries.broken : 0;
      if (broken && request.rustNested === "others") {
        state.waiting.push(folder);
        return;
      }
      const begun = { key, broken: broken + 1 };
      keepTries(cache, {
        ...begun,
        reason: "it was broken off twice",
        running: true,
      });
      result = await once(false);
      const reason = result.part?.partial[0] ?? result.failure?.reason;
      // One of its processes was killed, by the system for its memory say,
      // or for its time.
      const killed =
        reason !== undefined && /\bended by SIG|\btimed_out\b/.test(reason);
      keepTries(
        cache,
        reason === undefined
          ? undefined
          : { ...begun, reason, ...(killed ? {} : { broken: 0 }) },
      );
      if (killed && begun.broken < TRIES) result = { pending: key };
    }
    const { part, pending, failure } = result;
    if (part && !part.partial.length) {
      const crates = (part.builds ?? []).map((pkg) => ({
        ...pkg,
        folder: posix.join(dir, pkg.folder).replace(/^\.$/, ""),
      }));
      const other = otherFeatures(builds, crates);
      const configuration = `${checkout.configuration}, as ${dir} is built${other ? ` (${other})` : ""}`;
      configurations.push({
        configuration,
        files: own.map(({ path }) => path),
      });
      for (const { path } of own) homes.set(path, dir);
      const joint = joinRoots(
        projectId,
        [dir],
        [{ ...part, dir, covers: [dir] }],
        [],
        own,
        await openLibrary((part.probe as unknown as RustProbe).sysroot),
        openBeside(
          projectId,
          {
            builds,
            files: withItems,
            conditions,
            declared: joined.declared,
          },
          crates,
        ),
      );
      addAnswers(joined, joint.answers);
      for (const [path, each] of joint.items) items.set(path, each);
      found.push(...nestedBuilds(dir, part.builds ?? []));
      state.answered++;
    } else if (pending && before === undefined) state.waiting.push(folder);
    else
      state.failed.push({
        dir,
        reason: before ?? part?.partial[0] ?? failure?.reason ?? "no answer",
        ...(before !== undefined && tries?.had !== undefined
          ? { had: tries.had }
          : {}),
      });
  };
  try {
    for (const { package: folder, files: own } of folders)
      try {
        await look(folder, own);
      } catch (error) {
        // What goes wrong in a folder (a full disk, a right that is missing)
        // counts for it: the root's answers stand.
        if (request.signal?.aborted) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        state.failed.push({ dir: folder.dir, reason, had: 0 });
      }
  } finally {
    // Also when an edit ends it. After a hard kill the next index removes it
    // (sweepStaleRuns).
    if (nested.copy.path) await removeRun(nested.copy.path);
    nested.copy.lock?.close();
  }
  return {
    state,
    builds: found,
    items,
    configurations,
    folderOf: (path: string) => homes.get(path),
  };
}
