// SPDX-License-Identifier: MIT
// The index run: captures the tree, parses what changed, then runs each
// module's project analysis and resolution, and records the run's completion.
import { compare } from "./identity.js";
import type { SourceFilter } from "./source-filter.js";
import { analyzeModule } from "./indexer-analyze.js";
import type { InventorySnapshot } from "./live-inventory.js";
import {
  captureSources,
  excludedDirectories,
  walkFiles,
  changedContextPaths,
  claimPaths,
  verifyCapture,
} from "./indexer-capture.js";
import { summaries } from "./indexer-common.js";
import { publishEarly } from "./indexer-early.js";
import { keepInputs, keptAccess } from "./indexer-kept.js";
import { keptBySummary, parseChanged } from "./indexer-parse.js";
import {
  closeStaging,
  heldPaths,
  heldRecords,
  holdsAny,
  openStaging,
  stagedLinks,
  releaseHeld,
  type ParseStaging,
} from "./indexer-staging.js";
import {
  closeOverlap,
  finishAnalysis,
  openOverlap,
  startAnalyses,
} from "./indexer-overlap.js";
import { resolveModule } from "./indexer-resolve.js";
import { checkOwnFiles } from "./own-files.js";
import type { LanguageRegistry } from "./registry.js";
import { count, stage } from "./work.js";
import type {
  AnalysisPath,
  ModuleNotice,
  ContextFile,
  GraphFile,
  GraphStorage,
  Json,
  LanguageModule,
  ResolutionResult,
} from "./types.js";
import type { KeptState } from "./session.js";

export interface IndexReport {
  discovered: number;
  claimed: number;
  indexed: number;
  unchanged: number;
  removed: number;
  analyzed: number;
  symbols: number;
  links: number;
  unresolved: number;
  /** Links whose only target is a library outside the project. */
  library: number;
  contextFiles: number;
  unclaimedCount: number;
  failedCount: number;
  partialCount: number;
  unclaimed: string[];
  failed: string[];
  partial: string[];
  ignoredSymlinks: string[];
  errors: { path: string; message: string }[];
  analysisErrors: { module: string; message: string }[];
  resolutionErrors: { module: string; message: string }[];
  /** Notes from opted-in toolchain routes; absent when no module made one. */
  toolchains?: { module: string; note: Json }[];
  /** Per module that reported one: the analysis path and why (C-38A). */
  analysisPaths?: ({ module: string } & AnalysisPath)[];
  /**
   * Write transactions the run began without the write-ahead log, because
   * another connection was reading the store: each committed on its own,
   * with a full sync (slower, never different). Absent when none.
   */
  writesWithoutLog?: number;
  /** Problems modules went on past; absent when none was reported. */
  notices?: ({ module: string } & ModuleNotice)[];
}
export interface IndexOptions {
  excludeDirectories?: readonly string[];
  /** Git's ignore rules and `graph.exclude` (no filter: every file). */
  sourceFilter?: SourceFilter;
  excludeFiles?: readonly string[];
  /**
   * Opt-in toolchain routes, by module id (`graph.toolchain` in
   * .pymtheg/settings.json). A module not listed runs source-only.
   */
  toolchains?: Readonly<Record<string, Json>>;
  /**
   * Whether the settings the stored graph was completed under (the
   * command's checkpoint: toolchain routes, trust) are the run's, as read
   * with the run's ownership baseline (asked after the run begins): a
   * module none of whose inputs changed may then keep its analysis unread.
   * Absent, every module is analysed.
   */
  settingsUnchanged?: () => boolean;
  /** Whether what a module's toolchain gave for the stored graph holds: asked
   * only where none of the module's files changed. */
  toolchainStands?: (module: string) => Promise<boolean>;
  rustManifest?: string;
  /** The Rust route's all-features pass (`ToolchainRequest`). */
  rustAllFeatures?: boolean | "kept";
  /** See `ToolchainRequest.scriptsSince`. */
  scriptsSince?: number;
  /** See `ToolchainRequest.inBackground`. */
  inBackground?: boolean;
  /** See `ToolchainRequest.automatic`. */
  automatic?: boolean;
  /** See `ToolchainRequest.rustNested`. */
  rustNested?: true | "others";
  /** Whether modules may download missing dependencies into a shared cache (default true). */
  fetchDependencies?: boolean;
  /** False for a sync: see ProjectAnalysisContext.refreshDependencies. */
  refreshDependencies?: boolean;
  /** False for a sync: a stored failure that is retried stays while its
   * file is unchanged (indexer-parse.ts). */
  retryFailures?: boolean;
  /** C-109: this machine's declared Rust compiler inputs. */
  rustInputs?: import("../shared/config.js").RustInputs;
  /** Rebuildable directory for toolchain routes (default <root>/.pymtheg/rebuildable/toolchain). */
  toolchainDirectory?: string;
  /** Tools a route builds from Pymtheg's own source, shared by every project (default: in `toolchainDirectory`). */
  toolsDirectory?: string;
  /** The environment a toolchain is located from (default process.env). */
  environment?: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
  /** Progress through the captured files when comparing them with storage. */
  onFileCompared?: (path: string) => void;
  /** C-55: above this many bytes of stored JSON no input is kept (tests). */
  keptInputBytes?: number;
  /** Above this size parsed facts are staged as text (tests). */
  heldFactsBytes?: number;
  /** C-45: each module's kept state, when the index runs in a session. */
  kept?: (module: LanguageModule) => KeptState | undefined;
  /**
   * The tree as its source captures it (live-inventory.ts), in place of a
   * walk, and whether a watched one still stands (no change noticed since).
   * A file whose stored record the run keeps by its hash is not read.
   */
  inventory?: {
    capture: () => Promise<InventorySnapshot>;
    current?: (snapshot: InventorySnapshot) => boolean;
  };
}

export async function indexProject(
  root: string,
  registry: LanguageRegistry,
  store: GraphStorage,
  options: IndexOptions = {},
): Promise<IndexReport> {
  const staging = openStaging(options.heldFactsBytes);
  try {
    store.holdLinksIn?.(stagedLinks(staging));
    return await indexStaged(root, registry, store, options, staging);
  } finally {
    // First: after a cancel the store refuses the call below.
    closeStaging(staging);
    store.holdLinksIn?.(undefined);
  }
}

async function indexStaged(
  root: string,
  registry: LanguageRegistry,
  store: GraphStorage,
  options: IndexOptions,
  staging: ParseStaging,
): Promise<IndexReport> {
  const kept = keptAccess(store, options);
  const withoutLogBefore = store.writesWithoutLog?.() ?? 0;
  const report: IndexReport = {
    discovered: 0,
    claimed: 0,
    indexed: 0,
    unchanged: 0,
    removed: 0,
    analyzed: 0,
    symbols: 0,
    links: 0,
    unresolved: 0,
    library: 0,
    contextFiles: 0,
    unclaimedCount: 0,
    failedCount: 0,
    partialCount: 0,
    unclaimed: [],
    failed: [],
    partial: [],
    ignoredSymlinks: [],
    errors: [],
    analysisErrors: [],
    resolutionErrors: [],
  };
  const paths: string[] = [];
  const excluded = excludedDirectories(options.excludeDirectories);
  let snapshot: InventorySnapshot | undefined;
  const current = options.inventory?.current;
  const walk = async () => {
    if (options.inventory) {
      snapshot = await options.inventory.capture();
      paths.push(...inventoryPaths(snapshot, excluded, options, report));
      return;
    }
    paths.push(
      ...(await walkFiles(root, excluded, {
        excludeFiles: options.excludeFiles,
        onSymlink: (path) => report.ignoredSymlinks.push(path),
        filter: options.sourceFilter,
      })),
    );
  };
  // The run begins before it walks the tree and reads the store, so that any
  // other run's write from here on stops this one before it writes (C-22;
  // C-62: the walk too, so a file another run indexes after this run's walk
  // is never deleted by it). A mark found here belongs to a run that did not
  // finish or is still running: it may have replaced some files' records and
  // not others, while each still matches its source hash, so nothing it
  // touched can be trusted as unchanged.
  const unfinished =
    (await stage("store.beginRun", () => store.beginIndexRun?.())) === true;
  await stage("index.walk", walk);
  paths.sort(compare);
  const completed = await stage("store.beginRun", () =>
    store.completedAnalysis?.(),
  );
  const indexedBefore =
    (await stage("store.beginRun", () => store.indexedBefore?.())) === true;
  // Storage reads are deliberately outside all source/module error catches, before any writes.
  const oldFiles = await stage("index.previous", () => summaries(store));
  const oldFileByPath = new Map(oldFiles.map((file) => [file.path, file]));
  const oldContexts = await stage("index.previous", () => store.contexts());
  const claims = claimPaths(paths, registry, report);
  for (const module of new Set(claims.values())) checkOwnFiles(module.id);
  // A file the inventory hashes as its stored record, kept
  // unchanged by this run (keptBySummary, parseChanged's first test), is not
  // read again; neither is a stored failure a sync keeps unretried.
  const inventoryFiles =
    snapshot && new Map(snapshot.files.map((f) => [f.path, f]));
  const unread = (path: string, module: LanguageModule) => {
    const file = inventoryFiles?.get(path);
    const rebuild =
      !!completed &&
      module.incrementalAnalysis === true &&
      completed.get(module.id) !== module.version;
    const kept =
      file &&
      !file.reason &&
      keptBySummary(oldFileByPath.get(path), module, file.hash, {
        unfinished,
        rebuild,
        retryFailures: options.retryFailures !== false,
      });
    return kept ? file.hash : undefined;
  };
  const { captures, undecodable, contexts } = await captureSources(
    root,
    paths,
    registry,
    claims,
    report,
    options.sourceFilter,
    inventoryFiles && unread,
  );
  const dependencies = new Map(
    registry.modules
      .filter((module) => module.dependencyInputs)
      .map(
        (module) =>
          [
            module.id,
            oldContexts.filter((file) => file.dependency?.module === module.id),
          ] as const,
      ),
  );
  const changedContexts = changedContextPaths(
    oldContexts,
    contexts,
    unfinished,
  );
  // Followed context files, before and now, with the module that follows each.
  const followedContexts = new Map(
    [...oldContexts, ...contexts].flatMap((file) =>
      file.followedBy ? [[file.path, file.followedBy] as const] : [],
    ),
  );
  // A change in ownership or membership can affect project-wide lookups. The
  // modules that own a file now which they did not have, or had one that is
  // not theirs now:
  const otherFileSet = new Set([
    ...oldFiles
      .filter(({ path, module }) => claims.get(path)?.id !== module)
      .map((file) => file.module),
    ...[...claims]
      .filter(([path, { id }]) => oldFileByPath.get(path)?.module !== id)
      .map(([, module]) => module.id),
  ]);
  const canReuse =
    !unfinished &&
    completed &&
    store.beginIndexRun &&
    store.finishIndexRun &&
    store.analysisLinksAt &&
    !!store.moduleInputLinksAt;
  const reuses = (module: LanguageModule) =>
    !!canReuse &&
    module.incrementalAnalysis === true &&
    completed.get(module.id) === module.version &&
    (!otherFileSet.size ||
      module.scopesFileChanges === true ||
      (module.readsOwnFilesOnly === true && !otherFileSet.has(module.id)));
  // Why a run could not reuse earlier analyses (an observation).
  count(
    `index.reuse.${
      canReuse && !otherFileSet.size
        ? "yes"
        : unfinished
          ? "unfinished"
          : !completed
            ? "notCompleted"
            : "claimsChanged"
    }`,
  );
  if (changedContexts.length)
    count("index.changedContexts", changedContexts.length);
  const { cacheableFailures, changed, previousFiles, incompatible } =
    await parseChanged(
      {
        store,
        claims,
        captures,
        undecodable,
        oldFileByPath,
        completed,
        reuses,
        unfinished,
        retryFailures: options.retryFailures !== false,
        onFileCompared: options.onFileCompared,
        staging,
      },
      report,
    );
  // After an unfinished run every claimed file counts as changed, so no
  // module reuses an earlier analysis.
  if (unfinished) for (const path of claims.keys()) changed.add(path);
  // C-53: the parse results of a module that analyses are held until its
  // analysis and written once, with the analysed result, instead of being
  // written here and replaced there. A run stopped in between leaves its
  // unfinished mark, so the next run trusts no record and parses again.
  // Each held file is staged as the record the store would hold, so what a
  // module does to its analysis input never reaches a stored record.
  const deferring = new Set(
    registry.modules
      .filter((module) => module.analyze)
      .map((module) => module.id),
  );
  // Modules that may reuse their earlier analysis are handed the previous
  // records of the files they are given again (C-27).
  const reusing = new Set<string>();
  for (const module of registry.modules)
    if (reuses(module) && module.analyze && !incompatible.has(module.id))
      reusing.add(module.id);
  const removedFiles: GraphFile[] = [];
  for (const { path, module } of oldFiles)
    if (reusing.has(module) && !claims.has(path)) {
      const file = await store.getFile(path);
      if (file) removedFiles.push(file);
    }
  verifyCapture(
    store,
    registry,
    {
      root,
      excluded,
      filter: options.sourceFilter,
      excludeFiles: options.excludeFiles,
      paths,
      ...(snapshot && current ? { current: () => current(snapshot!) } : {}),
    },
    heldPaths(staging),
    captures,
    contexts,
  );
  const writeParsed = async (file: GraphFile) => {
    await store.replaceFile(file, cacheableFailures.has(file.path));
    report.indexed++;
  };
  // C-37: a run's file writes commit in bounded batches where the store can.
  const batched = <T>(action: () => Promise<T>): Promise<T> =>
    store.writeBatch ? store.writeBatch(action) : action();
  const unreadable = new Set(
    [...captures.values()]
      .filter((file) => file.status === "failed")
      .map((file) => file.path),
  );
  const resolutionScopes = new Map<string, ReadonlySet<string>>();
  const handedResolutions = new Map<string, ResolutionResult | "written">();
  // Each module's values for this run alone (ProjectAnalysisContext.runState).
  const runStates = new Map<string, Map<string, unknown>>();
  const analysis = {
    root,
    store,
    options,
    report,
    keptAccess: kept,
    claims,
    oldFiles,
    contexts,
    changed,
    changedContexts,
    followedContexts,
    indexedBefore,
    staging,
    reusing,
    previousFiles,
    ...(otherFileSet.size && { removedFiles }),
    dependencies,
    unreadable,
    cacheableFailures,
    resolutionScopes,
    handedResolutions,
    runStates,
    writeParsed,
    batched,
  };
  const analysing = registry.modules.filter((module) => module.analyze);
  const overlap = openOverlap(analysis, analysing);
  try {
    await stage("store.writeParsed", () =>
      batched(async () => {
        await store.replaceContexts([
          ...contexts,
          ...[...dependencies.values()].flat(),
        ]);
        for (const file of heldRecords(staging, { except: deferring })) {
          previousFiles.delete(file.path);
          await writeParsed(file);
        }
        releaseHeld(staging, { except: deferring });
        // A run holding files that its parse write used to write marks the
        // store here, as that write did: from now on any other run finds it
        // unfinished and takes over, so this run cannot later write analysis
        // of a tree that another run has already found current. This holds for
        // a module reusing its analysis too (C-27, C-36): without the claim, a
        // run that begins during that analysis finds no write since its start,
        // answers without writing, and this run then writes its analysis of
        // the older text (C-38A; the Go race test). A run stopped in such an
        // analysis therefore leaves its unfinished mark over the previous
        // complete rows.
        if (holdsAny(staging)) await store.claimIndexRun?.();
        if (!indexedBefore && oldFiles.length === 0) {
          // A module that has parsed has its input: it analyses meanwhile. The
          // others share this thread and the processors with their outlines.
          if (overlap) startAnalyses(overlap, (module) => !!module.parse);
          await publishEarly(
            store,
            staging,
            registry.modules.filter((module) => deferring.has(module.id)),
            options.signal,
            runStates,
            !!overlap,
          );
        }
        await stage("store.linkIndexes", () => store.buildLinkIndexes?.());
      }),
    );
    // Written: release every captured text (C-2). Only the context files and
    // which captures failed (`unreadable`) are needed from here on.
    captures.clear();
    for (const file of oldFiles)
      if (!claims.has(file.path)) {
        await store.removeFile(file.path);
        changed.add(file.path);
        report.removed++;
      }
    for (const module of analysing)
      if (overlap?.modules.has(module)) await finishAnalysis(overlap, module);
      else await analyzeModule(analysis, module);
  } finally {
    if (overlap) await closeOverlap(overlap);
  }
  await stage("store.finishFiles", () => store.finishFiles?.());
  if (dependencies.size)
    await store.replaceContexts([
      ...contexts,
      ...[...dependencies.values()].flat(),
    ]);
  // The modules that own at least one stored file, after analysis.
  const modules = new Set((await summaries(store)).map((file) => file.module));
  const resolution = {
    root,
    store,
    options,
    report,
    keptAccess: kept,
    contexts,
    dependencies,
    resolutionScopes,
    handedResolutions,
    runStates,
    modules,
    batched,
    staging,
  };
  for (const module of registry.modules)
    await resolveModule(resolution, module);
  const incremental = registry.modules.filter(
    (module) => module.incrementalAnalysis,
  );
  keepInputs(registry, store, kept);
  await stage("store.finishRun", () =>
    store.finishIndexRun?.(
      [...report.analysisErrors, ...report.resolutionErrors].some((error) =>
        incremental.some((module) => module.id === error.module),
      ),
      new Map(
        incremental
          .filter((module) => modules.has(module.id))
          .map((module) => [module.id, module.version]),
      ),
    ),
  );
  const withoutLog = (store.writesWithoutLog?.() ?? 0) - withoutLogBefore;
  if (withoutLog > 0) report.writesWithoutLog = withoutLog;
  return await stage("index.report", () =>
    finishReport(store, report, contexts),
  );
}

async function finishReport(
  store: GraphStorage,
  report: IndexReport,
  contexts: readonly ContextFile[],
): Promise<IndexReport> {
  for (const file of await summaries(store))
    if (file.status !== "clean") report[file.status].push(file.path);
  for (const file of contexts)
    if (file.status === "failed") report.failed.push(file.path);
  report.failed = [...new Set(report.failed)].sort(compare);
  report.partial.sort(compare);
  report.unclaimed.sort(compare);
  report.contextFiles = contexts.length;
  report.unclaimedCount = report.unclaimed.length;
  report.failedCount = report.failed.length;
  report.partialCount = report.partial.length;
  const counts = await store.counts?.();
  report.symbols = counts?.symbols ?? (await store.findSymbols()).length;
  report.links = counts?.links ?? (await store.links()).length;
  report.unresolved = counts?.unresolved ?? (await store.unresolved()).length;
  report.library =
    counts?.library ??
    (await store.links()).filter((link) => link.resolution === "library")
      .length;
  return report;
}

/**
 * The paths a walk with these exclusions would take of the tree an
 * inventory captured, with the links it would report.
 */
function inventoryPaths(
  snapshot: InventorySnapshot,
  excluded: ReadonlySet<string>,
  options: IndexOptions,
  report: IndexReport,
): string[] {
  const kept = (path: string, file: boolean) => {
    const parts = path.split("/");
    return (
      parts.slice(0, -1).every((part) => !excluded.has(part)) &&
      (!file || !options.excludeFiles?.includes(path))
    );
  };
  for (const path of snapshot.ignoredSymlinks)
    if (kept(path, false)) report.ignoredSymlinks.push(path);
  return [...snapshot.files.map((file) => file.path), ...snapshot.unclaimed]
    .filter((path) => kept(path, true))
    .sort(compare);
}
