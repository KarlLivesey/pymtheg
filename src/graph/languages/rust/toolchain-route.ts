// SPDX-License-Identifier: MIT
/**
 * C-43: the Rust toolchain route for one analysis. Runs rust-analyzer (or
 * reads its cached index), joins the index to the snapshot's parsed links
 * and returns each link's checkout answer, with a report note saying what
 * happened. Source-only links stand wherever there is no answer.
 */
import type { DerivedFor } from "./toolchain-derives.js";
import { countedNow, keepList, keptList } from "./toolchain-list.js";
import type { KeptList } from "./toolchain-counted-files.js";
import { nestedAnswers } from "./toolchain-nested.js";
import type { NestedFolder, FurtherInputs } from "./toolchain-cache.js";
import { mkdir, realpath } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import type {
  ContextFile,
  GraphFile,
  Json,
  ToolchainRequest,
} from "../../types.js";
import { contentHash } from "../../identity.js";
import { hashParts } from "../../../shared/identity.js";
import type { LibraryImpls } from "./library-impls.js";
import type { JoinOutcome } from "./toolchain-join.js";
import type { MacroItems } from "./toolchain-macro-items.js";
import {
  combinedKey,
  endedFromOutside,
  joinRoots,
  rootManifests,
  rootRequest,
  rootRuns,
  underRoot,
  uninstalledTarget,
  type RootFailure,
  type RootPart,
  type RootRun,
} from "./toolchain-roots.js";
import type { RustProbe } from "./toolchain-install.js";
import type { Environment } from "./toolchain-script-variables.js";
import { hasSecondRun } from "./toolchain-cache.js";
import { gapsByFile, unfinishedScripts } from "./toolchain-script-gaps.js";
import {
  allFeaturesPass,
  degraded,
  joinPass,
  asRequested,
} from "./toolchain-all-features.js";
import {
  ALL_FEATURES_SETTING,
  featureGates,
  fileConditions,
} from "./toolchain-feature-gates.js";
import { offFiles, waitingPackages, whyOff } from "./toolchain-features.js";
import { inputsReport, verifyRustInputs } from "./toolchain-inputs.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import {
  cargoHomeFor,
  installation,
  manifestPlan,
  prepareRun,
  resolvedKey,
  routeKey,
  runAnalyzer,
  sweepStaleRuns,
  type AnalyzerRun,
  type RunControls,
} from "./toolchain.js";

/** D24: a library answer as the analysis applies it (no evidence yet). */
export interface LibraryAnswer {
  ecosystem: "cargo" | "rust-std";
  unit: string;
  symbol: string;
  version?: string;
  versionSource?: string;
  /** The project's type whose derive writes the method that is called. */
  derivedFor?: DerivedFor;
}

export interface RouteAnswers {
  /** Per file, per parsed link index: the checkout symbol id. */
  answers: Map<string, Map<number, string>>;
  /** Per file, the items its macro calls declare by a name written there. */
  items: ReadonlyMap<string, MacroItems>;
  localAnswers: JoinOutcome["localAnswers"];
  /** Per file, per parsed link index: the library answer (D24). */
  libraryAnswers: Map<string, Map<number, LibraryAnswer>>;
  /** Design B: each answered link's trace, and each function's. */
  traces: JoinOutcome["traces"];
  functionTraces: JoinOutcome["functionTraces"];
  /** Per file, the code the answers' configuration switches off. */
  switchedOff: JoinOutcome["switchedOff"];
  rustAnalyzer: string;
  configuration: string;
  /** How Cargo builds each package, in the default and that other pass. */
  builds?: PackageBuilds[];
  allFeaturesBuilds?: PackageBuilds[];
  /** Files answered by the all-features pass, with its configuration. */
  configurations?: ReadonlyMap<string, string>;
  /** The conditions of the files the default pass has off as a whole. */
  fileConditions?: ReadonlyMap<string, string[]>;
  /** The configurations of packages below the root, and their files. */
  nestedConfigurations?: { configuration: string; files: string[] }[];
  /** Why links that wait for a feature have no answer. */
  whyOff?: string;
}

/**
 * Opens the library source the join reads: the index's locked packages and
 * the library of the toolchain whose sysroot is given.
 */
export type OpenLibrary = (sysroot: string) => Promise<LibraryImpls>;

/** Test hooks for the run (controlled clock and limit). */
let controls: RunControls = {};
export const setRunControls = (next: RunControls) => {
  controls = next;
};

/** Check the stored route key, observing payload reads that satisfy an index. */
export function resolvedRustRouteKey(
  root: string,
  directory: string,
  key: string,
  signal: AbortSignal | undefined,
  expectedCacheIdentity: string | undefined,
  user: Environment,
): Promise<string | null> {
  return resolvedKey(
    root,
    directory,
    key,
    expectedCacheIdentity === undefined ? {} : controls,
    signal,
    expectedCacheIdentity,
    user,
  );
}

function pendingRoute(request: ToolchainRequest): undefined {
  request.note({
    status: "stale",
    pending: true,
    reason:
      "Rust toolchain answers are pending: the route runs after this index",
  });
  return undefined;
}

const stale = (request: ToolchainRequest, reason: string) =>
  request.note({ status: "stale", reason });

/**
 * The route never makes the source-only result worse (C-43 review): any
 * failure other than cancellation is reported as `unavailable` with its
 * reason, and the source-only rows stand. A failure after the route's key
 * is known records that key (fifth review), so a warm query on an unchanged
 * checkout finds the index current instead of running the route again; any
 * change to an input of the key runs it again.
 */
export async function rustRoute(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
  openLibrary: OpenLibrary,
): Promise<RouteAnswers | undefined> {
  if (request.rustRefresh?.mode === "defer") {
    stale(request, "Rust toolchain answers are pending refresh");
    return undefined;
  }
  const known: { key?: string } = {};
  try {
    if (
      request.rustManifest === undefined &&
      !contextFiles.some((file) => file.path === "Cargo.toml") &&
      files.length
    )
      return await rootlessRoute(
        request,
        projectId,
        files,
        contextFiles,
        openLibrary,
      );
    return await route(
      request,
      projectId,
      files,
      contextFiles,
      openLibrary,
      known,
    );
  } catch (error) {
    if (request.signal?.aborted) throw error;
    const reason = `the toolchain route failed: ${error instanceof Error ? error.message : String(error)}`;
    if (request.rustRefresh?.mode === "check") {
      stale(request, reason);
      return undefined;
    }
    request.note({
      status: "unavailable",
      reason,
      ...(known.key === undefined ? {} : { key: known.key }),
    });
    return undefined;
  }
}

export type RunRoute = typeof route;

const EVERYTHING = "everything";
const SCRIPT = "script ";
const lacks = (failed: ReadonlySet<string>) =>
  failed.has(EVERYTHING) ? Infinity : failed.size;
/** The build scripts and macros that failed, and what else a run lacks; none
 * known where it was ended or never came to that. */
function failedIn(
  run: Awaited<ReturnType<typeof runAnalyzer>>,
): Set<string> | undefined {
  if ("unavailable" in run)
    return run.unfit && !endedFromOutside(run.unavailable)
      ? new Set([EVERYTHING, run.unavailable])
      : undefined;
  if (!("scip" in run)) return undefined;
  return new Set([
    ...run.partial,
    ...run.scriptGaps.map((gap) => SCRIPT + gap.package),
    ...Object.entries(run.withheld).map((each) => each.join(" ")),
    ...(run.expansions.failed ?? []).map((macro) => JSON.stringify(macro)),
  ]);
}

async function route(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
  openLibrary: OpenLibrary,
  /** The route's key once it is known, for a failure after that point. */
  known: { key?: string },
  /** One root of a rootless checkout: its run's part, not answers. */
  sub?: {
    collect: (part: RootPart) => void;
    /** A cache miss starts no run (a query's sync). */
    cacheOnly: boolean;
    probe: RustProbe | undefined;
    /** The root's probe, once its installation is known. */
    onProbe: (probe: RustProbe) => void;
    /** A cache-only run missed: the root's index is not cached. */
    onPending: (key: string) => void;
    /** For a folder below the checkout's root. */
    nested?: NestedFolder;
  },
): Promise<RouteAnswers | undefined> {
  const previous =
    request.rustRefresh?.mode === "check" ? request.rustRefresh : undefined;
  const unavailable = (reason: string, crashed?: true) => {
    if (previous) {
      stale(request, reason);
      return undefined;
    }
    request.note({
      status: "unavailable",
      reason,
      ...(known.key === undefined ? {} : { key: known.key }),
      ...(crashed ? { crashed } : {}),
    });
    return undefined;
  };
  if (!files.length) return unavailable("no Rust files");
  let root: string;
  try {
    root = await realpath(resolve(request.root));
  } catch {
    return unavailable(`the project root ${request.root} cannot be read`);
  }
  const rust = files.filter(
    (file) => file.module === "rust" && file.path.endsWith(".rs"),
  );
  const contexts = contextFiles.map((file) => ({
    path: file.path,
    text: file.status === "clean" ? file.text : undefined,
  }));
  const plan = manifestPlan(root, contexts, request.rustManifest);
  if ("unavailable" in plan) return unavailable(plan.unavailable);
  const workDir = resolve(request.workDir, "rust");
  // Folders of runs that are no longer live (killed, or not cleaned up).
  await sweepStaleRuns(workDir);
  if (plan.manifest && !previous) await mkdir(workDir, { recursive: true });
  const selected = plan.manifest
    ? prepareRun(
        root,
        { cargoHome: cargoHomeFor(request.environment) },
        contexts,
        workDir,
        plan.manifest,
      )
    : undefined;
  if (selected && "unavailable" in selected)
    return unavailable(selected.unavailable);
  const install = await installation(
    request.setting,
    request.environment,
    workDir,
    { root: request.root, checkout: request.checkout ?? request.root },
    request.signal,
    sub?.probe ?? previous?.probe,
  );
  if ("unavailable" in install) return unavailable(install.unavailable);
  sub?.onProbe(probeOf(install));
  const missingTarget = sub && uninstalledTarget(contexts, install);
  if (missingTarget) return unavailable(missingTarget);
  // The cheap checks, as the warm query's key makes them.
  const { nested } = sub ?? {};
  const cheap =
    selected ??
    prepareRun(
      root,
      install,
      contexts,
      workDir,
      undefined,
      // One in the checkout is in its list (toolchain-nested-key.ts).
      nested &&
        ((folder) => {
          const at = relative(nested.checkout, folder);
          return !at.startsWith("..") && !isAbsolute(at);
        }),
    );
  if ("unavailable" in cheap) return unavailable(cheap.unavailable);
  // C-109: this machine's declared compiler inputs, verified before the key.
  let prepared = cheap;
  if (request.rustInputs) {
    const verified = await verifyRustInputs(
      root,
      request.rustInputs,
      install.base.PATH ?? "",
      request.signal,
    );
    if ("unavailable" in verified)
      return unavailable(`declared compiler inputs: ${verified.unavailable}`);
    prepared = { ...cheap, inputs: verified };
  }
  const keyWith = async (list: KeptList) =>
    routeKey(
      install,
      rust.map((file) => ({ path: file.path, hash: file.hash })),
      contexts,
      nested
        ? await nested.counted(nested.dir, list, request.signal)
        : await countedNow(root, workDir, rust, contexts, list, request.signal),
      prepared,
      request.signal,
    );
  const onlyKept =
    !!sub?.cacheOnly || request.rustRefresh?.mode === "source-first";
  const runOf = async (
    base: Awaited<ReturnType<typeof keyWith>>,
    more: Pick<RunControls, "completing" | "fewerScripts">,
  ) => {
    // The verified cache load reports its key and retains its exact bytes.
    known.key = base.key;
    const run = await runAnalyzer(
      root,
      install,
      rust.map(({ path, text, hash, result }) => ({
        path,
        text,
        hash,
        result,
      })),
      contexts,
      workDir,
      base,
      request.signal,
      {
        ...controls,
        ...(request.rustAllFeatures === true ? { joined: true } : {}),
        ...(nested ? { nested } : {}),
        ...asRequested(request),
        ...more,
      },
      (key) => {
        known.key = key;
      },
      previous?.key,
      onlyKept,
    );
    return { base, run };
  };
  const list = await keptList(workDir);
  let { base, run } = await runOf(await keyWith(list), { completing: true });
  // No rule knows all that a build reads: where something fails, one more run
  // has more files, and its list is the project's if less fails with it.
  const failed = "declared" in run ? undefined : failedIn(run);
  if ("declared" in run) {
    const more = { ...list, declared: [...list.declared, ...run.declared] };
    await keepList(workDir, more);
    ({ base, run } = await runOf(await keyWith(more), {}));
  } else if (failed?.size && !list.wide && !previous && !onlyKept) {
    const others = [...base.counted.files].flatMap(([path, state]) =>
      state.startsWith("captured") ? [] : [path],
    );
    const tried = hashParts(install.identity, ...others, ...failed);
    const wide = { ...list, wide: true as const };
    const wider = list.tried === tried ? undefined : await keyWith(wide);
    if (wider && wider.counted.digest !== base.counted.digest) {
      const { key } = known;
      const onlyScripts = [...failed].every((each) => each.startsWith(SCRIPT));
      const second = await runOf(
        wider,
        onlyScripts ? { fewerScripts: failed.size } : {},
      );
      const still = "noBetter" in second.run ? failed : failedIn(second.run);
      if (still && lacks(still) < lacks(failed)) {
        await keepList(workDir, wide);
        ({ base, run } = second);
      } else {
        if (still) await keepList(workDir, { ...list, tried });
        if (key !== undefined) known.key = key;
      }
    }
  }
  if ("declared" in run || "noBetter" in run)
    return unavailable("its build scripts ask for more");
  if ("pending" in run && sub) {
    sub.onPending(base.key);
    return unavailable("the root's index is not cached; an index runs it");
  }
  if ("pending" in run) return pendingRoute(request);
  if ("unavailable" in run) return unavailable(run.unavailable, run.crashed);
  known.key = run.key;
  // Decoded by the run, before it was cached (sixth review D).
  const documents = run.documents;
  // A library root rust-analyzer did not index: its files have no answers.
  const indexed = new Set(documents.map((doc) => doc.path));
  // The run checks roots before caching; a cached index is complete.
  const partial = [
    ...new Set([
      ...run.partial,
      ...(run.facts.selected &&
      !rust.some(
        (file) =>
          file.path === run.facts.selected!.source &&
          file.result.status === "clean",
      )
        ? ["the selected Rust binary root has no clean source parse"]
        : []),
      ...run.facts.libraryRoots
        .filter((path) => !indexed.has(path))
        .map((path) => `crate root ${path} is not in the index`),
    ]),
  ];
  const binary = run.facts.selected;
  const configuration =
    configurationFor(install, run.target, run.cfgFlags) +
    (binary ? `, manifest ${plan.manifest}, bin ${binary.name}` : "");
  const probe = probeOf(install);
  if (sub) {
    // The files the run's gaps reach give no answers (as joinPass withholds them).
    const subWithheld = { ...run.withheld };
    const gapOf = gapsByFile(run);
    for (const file of rust) {
      const gap = gapOf(file.path);
      if (gap)
        subWithheld[file.path] ??=
          `build script of ${gap.package} did not finish`;
    }
    sub.collect({
      documents,
      withheld: subWithheld,
      partial,
      facts: run.facts,
      scripts: unfinishedScripts(run.scriptGaps),
      expansions: run.expansions,
      ...(run.builds ? { builds: run.builds } : {}),
      ...(run.further ? { further: run.further } : {}),
      // As the freshness check resolves it: an uncached run by its base key.
      key: run.cached || run.cacheIdentity ? run.key : base.key,
      cached: run.cached,
      configuration,
      probe: probe as unknown as Json,
      rustAnalyzer: install.analyzer,
      analyzerVersion: install.analyzerVersion,
      rustc: install.rustcVersion,
      elapsedMs: run.elapsedMs,
      ...(run.stages ? { stages: run.stages } : {}),
    });
    return undefined;
  }
  // Files where a proc macro failed to expand give no answers, nor do the
  // files of a package whose build script did not finish.
  const libraryImpls = await openLibrary(install.sysroot);
  const everyFeature =
    request.rustAllFeatures === "kept"
      ? hasSecondRun(workDir, base.key)
      : request.rustAllFeatures;
  const missingSites = everyFeature ? new Map<string, number[]>() : undefined;
  const { joined, items, withheld, scriptWithheld } = joinPass(
    run,
    rust,
    projectId,
    libraryImpls,
    missingSites,
  );
  // Code the default configuration does not compile, in files of its own or
  // inside others. What waits for a feature is answered by a second pass,
  // which a later run of the route makes: this one's answers are stored first.
  const configurations = new Map<string, string>();
  let allFeaturesBuilds: AnalyzerRun["builds"];
  /** What the further runs read, whose answers are taken. */
  const further: FurtherInputs[] = [];
  const unindexed = rust.filter(
    (file) =>
      file.result.status !== "failed" &&
      !indexed.has(file.path) &&
      !(file.path in withheld),
  );
  const builds = run.builds ?? [];
  const conditions =
    !partial.length && !plan.manifest
      ? offFiles(fileConditions(rust, contexts), rust, unindexed, builds)
      : new Map<string, string[]>();
  const gates = featureGates(conditions);
  const waiting =
    !partial.length && !plan.manifest
      ? waitingPackages(rust, builds, conditions)
      : [];
  const second =
    missingSites && (gates.size || waiting.length)
      ? await allFeaturesPass(
          request,
          {
            root,
            install,
            rust,
            files: unindexed,
            missingSites,
            contexts,
            workDir,
            base,
            controls,
            cacheOnly:
              request.rustAllFeatures === "kept" ||
              !run.cached ||
              !!previous ||
              request.rustRefresh?.mode === "source-first",
            projectId,
            libraryImpls,
            configuration: (second) =>
              configurationFor(install, second.target, second.cfgFlags).replace(
                "default features",
                "all features",
              ),
          },
          joined,
          items,
          configurations,
          (second) => {
            allFeaturesBuilds = second.builds;
            if (second.further) further.push(second.further);
          },
        )
      : undefined;
  const below =
    sub || plan.manifest || partial.length || !run.builds
      ? undefined
      : await nestedAnswers(
          request,
          projectId,
          {
            ...{ root, files, contextFiles, rust, items, indexed, workDir },
            ...{ builds: run.builds, configuration },
            analyzerMs: run.analyzerMs ?? run.elapsedMs,
          },
          joined,
          openLibrary,
          route,
        );
  // One that is not as it was kept counts for nothing, nor does one that a
  // run by itself still has to make: nobody else would.
  const allFeatures =
    (request.rustAllFeatures === "kept" && second?.state !== "used") ||
    (request.inBackground && second?.state === "pending")
      ? undefined
      : second;
  const why = whyOff(allFeatures);
  request.note({
    status: "available",
    rustAnalyzer: install.analyzer,
    version: install.analyzerVersion,
    rustc: install.rustcVersion,
    probe: probe as unknown as Json,
    ...(install.rustupToolchain ? { toolchain: install.rustupToolchain } : {}),
    configuration,
    target: run.target,
    cached: run.cached,
    ...(run.cacheIdentity ? { cacheIdentity: run.cacheIdentity } : {}),
    key: run.key,
    ...(prepared.inputs ? { inputs: inputsReport(prepared.inputs) } : {}),
    // An observation only; nothing depends on it.
    analyzerMs: Math.round(run.elapsedMs),
    ...(run.stages ? { stages: run.stages as unknown as Json } : {}),
    documents: joined.documents,
    partial,
    ...(degraded(run).length ? { degraded: degraded(run).slice(0, 20) } : {}),
    ...(run.scriptGaps.length
      ? {
          buildScriptWithheld: scriptWithheld,
          unfinishedScripts: unfinishedScripts(run.scriptGaps),
        }
      : {}),
    ...(allFeatures ? { allFeatures } : {}),
    ...(run.secondRun ? { secondRun: run.secondRun as Json } : {}),
    ...((gates.size || waiting.length) && !allFeatures
      ? {
          featureGated: {
            files: gates.size,
            links: waiting.reduce((sum, { links }) => sum + links, 0),
            setting: ALL_FEATURES_SETTING,
          },
        }
      : {}),
    ...(below ? { nested: below.state as unknown as Json } : {}),
    ...(further.length || below?.further.length
      ? {
          further: [...further, ...(below?.further ?? [])] as unknown as Json,
        }
      : {}),
    withheld: withheld as unknown as Json,
    // Why answers under attribute macros stay withheld, when none is read.
    ...(run.expansions.unavailable
      ? { expansionsUnavailable: run.expansions.unavailable }
      : {}),
    join: joined.counts as unknown as Json,
  });
  // A partial index answers no link: a missing build script output or
  // dependency can make rust-analyzer name another item of the same name.
  if (partial.length) return undefined;
  for (const [path, own] of below?.items ?? []) items.set(path, own);
  return {
    items,
    ...routeAnswers(
      joined,
      contextFiles,
      (path) => posix.join(below?.folderOf(path) ?? "", "Cargo.lock"),
      install.analyzerVersion,
      configuration,
      configurations,
    ),
    ...(why ? { whyOff: why } : {}),
    ...(below ? { nestedConfigurations: below.configurations } : {}),
    fileConditions: conditions,
    ...(run.builds
      ? { builds: [...run.builds, ...(below?.builds ?? [])] }
      : {}),
    ...(allFeaturesBuilds ? { allFeaturesBuilds } : {}),
  };
}

const probeOf = (install: RustProbe): RustProbe => ({
  stamp: install.stamp,
  analyzerVersion: install.analyzerVersion,
  rustcVersion: install.rustcVersion,
  sysroot: install.sysroot,
  host: install.host,
  identity: install.identity,
  configuration: install.configuration,
  ...(install.rustupToolchain
    ? { rustupToolchain: install.rustupToolchain }
    : {}),
});

/**
 * D24: a dependency's version is the lockfile's, recorded only when the
 * Cargo.lock (a clean context file) lists that package at exactly the
 * version rust-analyzer resolved; never a standard-library version.
 */
function lockedIn(
  contextFiles: readonly ContextFile[],
  path: string,
): Set<string> {
  const lock = contextFiles.find(
    (file) => file.path === path && file.status === "clean",
  )?.text;
  const locked = new Set<string>();
  if (lock)
    for (const block of lock.split(/^\[\[package\]\]\s*$/m).slice(1)) {
      const name = /^name = "([^"]+)"/m.exec(block)?.[1];
      const version = /^version = "([^"]+)"/m.exec(block)?.[1];
      if (name && version) locked.add(`${name} ${version}`);
    }
  return locked;
}

/** The route's answers; `lockFor` names the lock that versions a file's library answers. */
function routeAnswers(
  joined: JoinOutcome,
  contextFiles: readonly ContextFile[],
  lockFor: (path: string) => string,
  rustAnalyzer: string,
  configuration: string,
  /** Files answered by the all-features pass, with its configuration. */
  configurations: ReadonlyMap<string, string> = new Map(),
): Omit<RouteAnswers, "items"> {
  const libraryAnswers = new Map<string, Map<number, LibraryAnswer>>();
  for (const [path, group] of joined.libraryAnswers) {
    const lock = lockFor(path);
    const locked = lockedIn(contextFiles, lock);
    const out = new Map<number, LibraryAnswer>();
    for (const [index, key] of group)
      out.set(index, {
        ecosystem: key.ecosystem,
        unit: key.unit,
        symbol: key.symbol,
        ...(key.ecosystem === "cargo" &&
        locked.has(`${key.unit} ${key.scipVersion}`)
          ? { version: key.scipVersion, versionSource: lock }
          : {}),
        ...(key.derivedFor === undefined ? {} : { derivedFor: key.derivedFor }),
      });
    libraryAnswers.set(path, out);
  }
  return {
    answers: joined.answers,
    localAnswers: joined.localAnswers,
    libraryAnswers,
    traces: joined.traces,
    functionTraces: joined.functionTraces,
    switchedOff: joined.switchedOff,
    rustAnalyzer,
    configuration,
    ...(configurations.size ? { configurations } : {}),
  };
}

/** Root manifests run at once (each is a rust-analyzer process and its build). */
const ROOT_WORKERS = Math.max(1, Math.min(4, availableParallelism() >> 2));

/**
 * A checkout with no root Cargo.toml: one run per root manifest, joined
 * together (toolchain-roots.ts). A query's sync loads cached indexes only
 * and is stale when the combined key moved.
 */
async function rootlessRoute(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
  openLibrary: OpenLibrary,
): Promise<RouteAnswers | undefined> {
  const plainContexts = contextFiles.map((file) => ({
    path: file.path,
    text: file.status === "clean" ? file.text : undefined,
  }));
  const roots = rootManifests(plainContexts);
  const check =
    request.rustRefresh?.mode === "check" ? request.rustRefresh : undefined;
  if (!roots.length) {
    request.note({
      status: "unavailable",
      reason: "no Cargo.toml at the project root",
    });
    return undefined;
  }
  const parts: (RootPart & { dir: string; covers: string[] })[] = [];
  const failed: RootFailure[] = [];
  const probes: Record<string, RustProbe> = {};
  // Source first: every run loads its cache only; a miss leaves the route
  // pending for a later index (as one root's route does).
  const sourceFirst = request.rustRefresh?.mode === "source-first";
  let pending = false;
  // Observations only: each run's wall time, for the slowest in the note.
  const times: {
    root: string;
    ms: number;
    stages?: Record<string, number>;
  }[] = [];
  const started = performance.now();
  const runRoot = async (run: RootRun) => {
    const runStarted = performance.now();
    try {
      await runOne(run);
    } finally {
      const stages = parts.find((part) => part.dir === run.dir)?.stages;
      times.push({
        root: run.dir === "" ? `group of ${run.covers.length}` : run.dir,
        ms: Math.round(performance.now() - runStarted),
        ...(stages ? { stages } : {}),
      });
    }
  };
  const runOne = async (run: RootRun) => {
    request.signal?.throwIfAborted();
    let missed = false;
    const fail = (
      reason: string,
      key?: string,
      again = endedFromOutside(reason),
      crashed = false,
    ) => {
      for (const dir of run.covers) {
        // One that only its cache was asked of still has the reason it had.
        const before = missed && check?.roots?.find(({ root }) => root === dir);
        failed.push({
          ...{ dir, reason, again: missed || again, crashed },
          ...(before
            ? { reason: before.reason, again: before.again === true }
            : {}),
          ...(key === undefined ? {} : { key }),
        });
      }
    };
    const sub = rootRequest(request, run.dir, (note) => {
      const n = note as Record<string, unknown>;
      if (n.status === "unavailable" || n.status === "stale")
        fail(
          String(n.reason),
          typeof n.key === "string" ? n.key : undefined,
          undefined,
          n.crashed === true,
        );
    });
    const { rustRefresh: _refresh, ...plain } = sub;
    void _refresh;
    // A group runs at the checkout root over its members' files, with its
    // workspace manifest written into the run's copy only.
    const inGroup = (path: string) =>
      run.covers.some((dir) => path.startsWith(dir + "/"));
    const runFiles =
      "manifest" in run
        ? files.filter((file) => inGroup(file.path))
        : underRoot(files, run.dir);
    const runContexts =
      "manifest" in run
        ? [
            ...contextFiles,
            {
              path: "Cargo.toml",
              text: run.manifest,
              hash: contentHash(Buffer.from(run.manifest)),
              status: "clean" as const,
              diagnostics: [],
            },
          ]
        : underRoot(contextFiles, run.dir);
    try {
      await route(
        plain,
        projectId,
        runFiles,
        runContexts,
        openLibrary,
        {},
        {
          cacheOnly: check !== undefined || sourceFirst,
          onPending: () => {
            pending = missed = true;
          },
          // Each root reuses only its own probe: the stamp covers the root's
          // own toolchain file.
          probe: check?.probe.roots?.[run.dir],
          onProbe: (probe) => {
            probes[run.dir] = probe;
          },
          collect: (part) => {
            parts.push({ ...part, dir: run.dir, covers: run.covers });
          },
        },
      );
    } catch (error) {
      if (request.signal?.aborted) throw error;
      // A full disk, a right that is missing.
      const outside = error instanceof Error && "code" in error;
      fail(
        error instanceof Error ? error.message : String(error),
        undefined,
        outside,
      );
    }
  };
  // ROOT_WORKERS runs at a time.
  const queue = rootRuns(plainContexts, roots);
  await Promise.all(
    Array.from({ length: Math.min(ROOT_WORKERS, queue.length) }, async () => {
      for (let run = queue.shift(); run !== undefined; run = queue.shift())
        await runRoot(run);
    }),
  );
  // Joined in root order, whatever order the runs finished in.
  const order = (part: { covers: string[] }) => roots.indexOf(part.covers[0]!);
  parts.sort((a, b) => order(a) - order(b));
  if (sourceFirst && pending) return pendingRoute(request);
  const keyOf = (f: { reason: string; key?: string }) =>
    f.key ?? `unavailable:${f.reason}`;
  if (!parts.length) {
    const key = combinedKey(
      roots.map((dir) => [
        dir,
        keyOf(failed.find((f) => f.dir === dir) ?? { reason: "" }),
      ]),
    );
    if (check) stale(request, "no root's index is cached");
    else
      request.note({
        status: "unavailable",
        reason: `no root manifest's index could be used: ${failed[0]?.dir || "."}: ${failed[0]?.reason ?? ""}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ""}`,
        key,
        ...(failed.every(({ crashed }) => crashed) ? { crashed: true } : {}),
        roots: failed
          .slice(0, 20)
          .map((f) => ({ root: f.dir, reason: f.reason })) as unknown as Json,
      });
    return undefined;
  }
  const rust = files.filter(
    (file) => file.module === "rust" && file.path.endsWith(".rs"),
  );
  const { answers, items, builds, note } = joinRoots(
    projectId,
    roots,
    parts,
    failed,
    rust,
    await openLibrary((parts[0]!.probe as unknown as RustProbe).sysroot),
  );
  if (check && (note as { key: string }).key !== check.key) {
    stale(request, "Rust toolchain inputs changed");
    return undefined;
  }
  request.note({
    ...(note as Record<string, Json>),
    probe: {
      ...(parts[0]!.probe as Record<string, Json>),
      roots: probes as unknown as Json,
    },
    routeMs: Math.round(performance.now() - started),
    slowest: times.sort((a, b) => b.ms - a.ms).slice(0, 5) as unknown as Json,
  });
  const rootless = routeAnswers(
    answers,
    contextFiles,
    (path) => {
      const dir = roots
        .filter((root) => path.startsWith(root + "/"))
        .sort((a, b) => b.length - a.length)[0];
      return posix.join(dir ?? "", "Cargo.lock");
    },
    parts[0]!.analyzerVersion,
    (note as { configuration: string }).configuration,
  );
  return { ...rootless, items, builds };
}

/**
 * The configuration as it ran: the host, or the configured build target,
 * and the `--cfg` flags the Cargo configuration's rustflags add.
 */
const configurationFor = (
  install: { configuration: string; host: string },
  target: string,
  cfgFlags: readonly string[] = [],
) =>
  (target === install.host
    ? install.configuration
    : install.configuration.replace(
        `${install.host} (host)`,
        `${target} ([build] target)`,
      )) +
  (cfgFlags.length
    ? `, rustflags ${cfgFlags.map((flag) => `--cfg ${flag}`).join(" ")}`
    : "");
