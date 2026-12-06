// SPDX-License-Identifier: MIT
/**
 * C-43: the Rust toolchain route for one analysis. Runs rust-analyzer (or
 * reads its cached index), joins the index to the snapshot's parsed links
 * and returns each link's checkout answer, with a report note saying what
 * happened. Source-only links stand wherever there is no answer.
 */
import { mkdir, realpath } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { posix, resolve } from "node:path";
import type {
  ContextFile,
  GraphFile,
  Json,
  ToolchainRequest,
} from "../../types.js";
import { contentHash } from "../../identity.js";
import type { JoinOutcome } from "./toolchain-join.js";
import {
  combinedKey,
  joinRoots,
  nestedRoots,
  rootManifests,
  rootRequest,
  rootRuns,
  underRoot,
  uninstalledTarget,
  type RootPart,
  type RootRun,
} from "./toolchain-roots.js";
import type { RustProbe } from "./toolchain-install.js";
import { gapOf } from "./toolchain-script-gaps.js";
import {
  allFeaturesPass,
  degraded,
  joinPass,
} from "./toolchain-all-features.js";
import { featureGated } from "./toolchain-feature-gates.js";
import { inputsReport, verifyRustInputs } from "./toolchain-inputs.js";
import {
  cargoHomeFor,
  installation,
  manifestPlan,
  prepareRun,
  resolvedKey,
  routeKey,
  runAnalyzer,
  sweepStaleRuns,
  verifiedStandardImpls,
  type RunControls,
} from "./toolchain.js";

/** D24: a library answer as the analysis applies it (no evidence yet). */
export interface LibraryAnswer {
  ecosystem: "cargo" | "rust-std";
  unit: string;
  symbol: string;
  version?: string;
  versionSource?: string;
}

export interface RouteAnswers {
  /** Per file, per parsed link index: the checkout symbol id. */
  answers: Map<string, Map<number, string>>;
  localAnswers: JoinOutcome["localAnswers"];
  /** Per file, per parsed link index: the library answer (D24). */
  libraryAnswers: Map<string, Map<number, LibraryAnswer>>;
  /** Design B: each answered link's trace, and each function's. */
  traces: JoinOutcome["traces"];
  functionTraces: JoinOutcome["functionTraces"];
  rustAnalyzer: string;
  configuration: string;
  /** Files answered by the all-features pass, with its configuration. */
  configurations?: ReadonlyMap<string, string>;
  /** Rust files no pass indexed (a root run only; for nested workspaces). */
  unindexed?: readonly string[];
  /** Package folders the root run's Cargo graph holds (CargoFacts). */
  packageFolders?: readonly string[];
}

/** Test hooks for the run (controlled clock and limit). */
let controls: RunControls = {};
export const setRunControls = (next: RunControls) => {
  controls = next;
};

/** Check the stored route key, observing payload reads that satisfy an index. */
export function resolvedRustRouteKey(
  directory: string,
  key: string,
  signal?: AbortSignal,
  expectedCacheIdentity?: string,
): Promise<string | null> {
  return resolvedKey(
    directory,
    key,
    expectedCacheIdentity === undefined ? {} : controls,
    signal,
    expectedCacheIdentity,
  );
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
      return await rootlessRoute(request, projectId, files, contextFiles);
    const answers = await route(
      request,
      projectId,
      files,
      contextFiles,
      known,
    );
    return answers && request.rustManifest === undefined
      ? await withNestedWorkspaces(
          request,
          projectId,
          files,
          contextFiles,
          answers,
        )
      : answers;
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

async function route(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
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
    onPending: () => void;
  },
): Promise<RouteAnswers | undefined> {
  const previous =
    request.rustRefresh?.mode === "check" ? request.rustRefresh : undefined;
  const unavailable = (reason: string) => {
    if (previous) {
      stale(request, reason);
      return undefined;
    }
    request.note({
      status: "unavailable",
      reason,
      ...(known.key === undefined ? {} : { key: known.key }),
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
    request.root,
    request.signal,
    sub?.probe ?? previous?.probe,
  );
  if ("unavailable" in install) return unavailable(install.unavailable);
  sub?.onProbe(probeOf(install));
  const missingTarget = sub && uninstalledTarget(contexts, install);
  if (missingTarget) return unavailable(missingTarget);
  // The cheap checks, as the warm query's key makes them.
  const cheap = selected ?? prepareRun(root, install, contexts, workDir);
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
  const base = await routeKey(
    root,
    install,
    rust.map((file) => ({ path: file.path, hash: file.hash })),
    contexts,
    prepared,
    request.signal,
  );
  // The verified cache load reports its key and retains its exact bytes.
  known.key = base.key;
  const run = await runAnalyzer(
    root,
    install,
    rust.map((file) => ({ path: file.path, text: file.text, hash: file.hash })),
    contexts,
    workDir,
    base,
    request.signal,
    controls,
    (key) => {
      known.key = key;
    },
    previous?.key,
    sub?.cacheOnly || request.rustRefresh?.mode === "source-first",
  );
  if ("pending" in run && sub) {
    sub.onPending();
    return unavailable("the root's index is not cached; an index runs it");
  }
  if ("pending" in run) {
    request.note({
      status: "stale",
      pending: true,
      reason:
        "Rust toolchain answers are pending: the route runs after this index",
    });
    return undefined;
  }
  if ("unavailable" in run) return unavailable(run.unavailable);
  known.key = run.key;
  const standardImpls = await verifiedStandardImpls(install, request.signal);
  if (standardImpls.stamp !== base.standardImpls.stamp)
    return unavailable("standard-library implementation evidence changed");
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
    for (const file of rust) {
      const gap = gapOf(run.scriptGaps, file.path);
      if (gap)
        subWithheld[file.path] ??=
          `build script of ${gap.package} did not finish`;
    }
    sub.collect({
      documents,
      withheld: subWithheld,
      partial,
      facts: run.facts,
      standardImpls: standardImpls.methods,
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
  const { joined, withheld, scriptWithheld } = joinPass(
    run,
    rust,
    projectId,
    standardImpls.methods,
  );
  // Rust files the default configuration does not compile (a module behind
  // a non-default feature): a second pass with every feature on.
  const configurations = new Map<string, string>();
  const unindexed = rust.filter(
    (file) =>
      file.result.status !== "failed" &&
      !indexed.has(file.path) &&
      !(file.path in withheld),
  );
  const allFeatures =
    !partial.length && !plan.manifest && featureGated(unindexed, rust, contexts)
      ? await allFeaturesPass(
          request,
          {
            root,
            install,
            rust,
            files: unindexed,
            contexts,
            workDir,
            base,
            controls,
            cacheOnly:
              !!previous || request.rustRefresh?.mode === "source-first",
            projectId,
            standardImpls: standardImpls.methods,
            configuration: (second) =>
              configurationFor(install, second.target, second.cfgFlags).replace(
                "default features",
                "all features",
              ),
          },
          joined,
          configurations,
        )
      : undefined;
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
    documents: joined.documents,
    partial,
    ...(run.scriptGaps.length
      ? { degraded: degraded(run), buildScriptWithheld: scriptWithheld }
      : {}),
    ...(allFeatures ? { allFeatures } : {}),
    withheld: withheld as unknown as Json,
    join: joined.counts as unknown as Json,
  });
  // A partial index answers no link: a missing build script output or
  // dependency can make rust-analyzer name another item of the same name.
  if (partial.length) return undefined;
  return {
    ...routeAnswers(
      joined,
      () => lockedIn(contextFiles, "Cargo.lock"),
      install.analyzerVersion,
      configuration,
      configurations,
    ),
    unindexed: unindexed
      .filter((file) => !configurations.has(file.path))
      .map((file) => file.path),
    ...(run.facts.packageFolders
      ? { packageFolders: run.facts.packageFolders }
      : {}),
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

/** The route's answers; `lockFor` gives the lock that versions a file's library answers. */
function routeAnswers(
  joined: JoinOutcome,
  lockFor: (path: string) => Set<string>,
  rustAnalyzer: string,
  configuration: string,
  /** Files answered by the all-features pass, with its configuration. */
  configurations: ReadonlyMap<string, string> = new Map(),
): RouteAnswers {
  const libraryAnswers = new Map<string, Map<number, LibraryAnswer>>();
  for (const [path, group] of joined.libraryAnswers) {
    const locked = lockFor(path);
    const out = new Map<number, LibraryAnswer>();
    for (const [index, key] of group)
      out.set(index, {
        ecosystem: key.ecosystem,
        unit: key.unit,
        symbol: key.symbol,
        ...(key.ecosystem === "cargo" &&
        locked.has(`${key.unit} ${key.scipVersion}`)
          ? { version: key.scipVersion, versionSource: "Cargo.lock" }
          : {}),
      });
    libraryAnswers.set(path, out);
  }
  return {
    answers: joined.answers,
    localAnswers: joined.localAnswers,
    libraryAnswers,
    traces: joined.traces,
    functionTraces: joined.functionTraces,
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
  const sourceFirst = request.rustRefresh?.mode === "source-first";
  const started = performance.now();
  const { parts, failed, probes, pending, times } = await runRoots(
    request,
    projectId,
    files,
    contextFiles,
    rootRuns(plainContexts, roots),
  );
  // Joined in root order, whatever order the runs finished in.
  const order = (part: { covers: string[] }) => roots.indexOf(part.covers[0]!);
  parts.sort((a, b) => order(a) - order(b));
  if (sourceFirst && pending) {
    request.note({
      status: "stale",
      pending: true,
      reason:
        "Rust toolchain answers are pending: the route runs after this index",
    });
    return undefined;
  }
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
        roots: failed
          .slice(0, 20)
          .map((f) => ({ root: f.dir, reason: f.reason })) as unknown as Json,
      });
    return undefined;
  }
  const rust = files.filter(
    (file) => file.module === "rust" && file.path.endsWith(".rs"),
  );
  const { answers, note } = joinRoots(projectId, roots, parts, failed, rust);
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
  return routeAnswers(
    answers,
    (path) => {
      const dir = roots
        .filter((root) => path.startsWith(root + "/"))
        .sort((a, b) => b.length - a.length)[0];
      return lockedIn(contextFiles, posix.join(dir ?? "", "Cargo.lock"));
    },
    parts[0]!.analyzerVersion,
    (note as { configuration: string }).configuration,
  );
}

/**
 * A checkout with a root Cargo.toml whose run left Rust files unindexed in
 * folders of their own: a nested workspace (examples with their own
 * `[workspace]`) or a package outside the root's Cargo graph. Each such
 * folder runs as a root of its own, as a user who opened it would, and only
 * the files the root run left unindexed take its answers, each recording
 * that root in its configuration. A run that gives nothing leaves those
 * files source-only; the root's answers stand either way.
 */
async function withNestedWorkspaces(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
  answers: RouteAnswers,
): Promise<RouteAnswers> {
  const { unindexed = [], packageFolders } = answers;
  if (!unindexed.length || !packageFolders) return answers;
  const plainContexts = contextFiles.map((file) => ({
    path: file.path,
    text: file.status === "clean" ? file.text : undefined,
  }));
  const roots = nestedRoots(unindexed, packageFolders, plainContexts);
  if (!roots.length) return answers;
  const { parts, failed } = await runRoots(
    request,
    projectId,
    files,
    contextFiles,
    roots.map((dir) => ({ dir, covers: [dir] })),
  );
  const note = {
    status: "nested",
    roots: roots.length,
    failed: failed
      .slice(0, 20)
      .map((f) => ({ root: f.dir, reason: f.reason })) as unknown as Json,
  };
  if (!parts.length) {
    request.note({ ...note, answeredFiles: 0 });
    return answers;
  }
  const rust = files.filter(
    (file) => file.module === "rust" && file.path.endsWith(".rs"),
  );
  const { answers: joined } = joinRoots(
    projectId,
    roots,
    parts,
    failed,
    rust,
    new Set(unindexed),
  );
  const rootOf = (path: string) =>
    roots
      .filter((dir) => path.startsWith(dir + "/"))
      .sort((a, b) => b.length - a.length)[0] ?? "";
  const nested = routeAnswers(
    joined,
    (path) => lockedIn(contextFiles, posix.join(rootOf(path), "Cargo.lock")),
    parts[0]!.analyzerVersion,
    "",
  );
  const configurations = new Map(answers.configurations ?? []);
  const configurationOf = (path: string) => {
    const dir = rootOf(path);
    const part = parts.find((p) => p.dir === dir);
    return `${part?.configuration ?? answers.configuration}, workspace ${dir}`;
  };
  const merged = {
    ...answers,
    answers: new Map(answers.answers),
    localAnswers: new Map(answers.localAnswers),
    libraryAnswers: new Map(answers.libraryAnswers),
    traces: new Map(answers.traces),
    functionTraces: new Map(answers.functionTraces),
  };
  const answered = new Set<string>();
  for (const [path, group] of nested.answers) {
    merged.answers.set(path, group);
    answered.add(path);
  }
  for (const [path, group] of nested.libraryAnswers) {
    merged.libraryAnswers.set(path, group);
    answered.add(path);
  }
  for (const [path, set] of nested.localAnswers)
    merged.localAnswers.set(path, set);
  for (const [path, group] of nested.traces) merged.traces.set(path, group);
  for (const [id, trace] of nested.functionTraces)
    if (!merged.functionTraces.has(id)) merged.functionTraces.set(id, trace);
  for (const path of answered) configurations.set(path, configurationOf(path));
  request.note({ ...note, answeredFiles: answered.size });
  return { ...merged, configurations };
}

/**
 * Runs the route once per root (toolchain-roots.ts), ROOT_WORKERS at a time;
 * each run's part, or why it gave none. A query's check and a source-first
 * index load cached indexes only.
 */
async function runRoots(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
  runs: readonly RootRun[],
) {
  const parts: (RootPart & { dir: string; covers: string[] })[] = [];
  const failed: { dir: string; reason: string; key?: string }[] = [];
  const probes: Record<string, RustProbe> = {};
  // Source first: every run loads its cache only; a miss leaves the route
  // pending for a later index (as one root's route does).
  const check =
    request.rustRefresh?.mode === "check" ? request.rustRefresh : undefined;
  const sourceFirst = request.rustRefresh?.mode === "source-first";
  let pending = false;
  // Observations only: each run's wall time, for the slowest in the note.
  const times: {
    root: string;
    ms: number;
    stages?: Record<string, number>;
  }[] = [];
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
    const fail = (reason: string, key?: string) => {
      for (const dir of run.covers)
        failed.push({ dir, reason, ...(key === undefined ? {} : { key }) });
    };
    const sub = rootRequest(request, run.dir, (note) => {
      const n = note as Record<string, unknown>;
      if (n.status === "unavailable" || n.status === "stale")
        fail(String(n.reason), typeof n.key === "string" ? n.key : undefined);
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
        {},
        {
          cacheOnly: check !== undefined || sourceFirst,
          onPending: () => {
            pending = true;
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
      fail(error instanceof Error ? error.message : String(error));
    }
  };
  // ROOT_WORKERS runs at a time.
  const queue = [...runs];
  await Promise.all(
    Array.from({ length: Math.min(ROOT_WORKERS, queue.length) }, async () => {
      for (let run = queue.shift(); run !== undefined; run = queue.shift())
        await runRoot(run);
    }),
  );
  return { parts, failed, probes, pending, times };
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
