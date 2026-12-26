// SPDX-License-Identifier: MIT
// One module's project analysis: its input, the call, the validation of what
// it returned and the write of its results.
import { storedFacts } from "./indexer-resolve-input.js";
import { setImmediate } from "node:timers/promises";
import { toolchainWorkDirectory } from "../project/local-trust.js";
import { decidedByLink } from "./analysis.js";
import {
  checkDependencyInputs,
  createDependencyInputs,
  dependencyRecords,
  verifiedOnlyByModule,
} from "./dependency-inputs.js";
import { checkForWrite, compare, contentHash, resultText } from "./identity.js";
import type { IndexOptions, IndexReport } from "./indexer.js";
import {
  failure,
  message,
  ownsContext,
  placeholder,
  read,
  runStateOf,
  versionSources,
} from "./indexer-common.js";
import type { KeptAccess } from "./indexer-kept.js";
import { InstallationError } from "./own-files.js";
import {
  analysisInput,
  emittedResults,
  returnedResults,
  type AnalysisResults,
} from "./indexer-analysis-input.js";
import {
  clearDecisions,
  clearResults,
  heldModulePaths,
  heldRecord,
  heldRecords,
  releaseHeld,
  releaseHeldAt,
  reviseStagedResults,
  stageDecisions,
  stageResult,
  type ParseStaging,
} from "./indexer-staging.js";
import { analysisInput as keptAnalysisInput, guard } from "./kept-input.js";
import type {
  ParseResult,
  AnalysisPath,
  ModuleNotice,
  ResolutionResult,
  AnalyzedFile,
  ContextFile,
  DecidedFiles,
  GraphFile,
  GraphStorage,
  LanguageModule,
  ProjectAnalysisContext,
  ToolchainRequest,
} from "./types.js";
import { count, stage } from "./work.js";

/** What a module's analysis reads from, and writes back to, its index run. */
export interface AnalysisRun {
  root: string;
  store: GraphStorage;
  options: IndexOptions;
  report: IndexReport;
  keptAccess: KeptAccess;
  claims: ReadonlyMap<string, LanguageModule>;
  oldFiles: readonly { path: string; module: string }[];
  contexts: readonly ContextFile[];
  changed: ReadonlySet<string>;
  changedContexts: readonly string[];
  /** Followed context paths (before or now) and the module following each. */
  followedContexts: ReadonlyMap<string, string>;
  indexedBefore: boolean;
  /** Each analysing module's held parse records (C-53). */
  staging: ParseStaging;
  reusing: ReadonlySet<string>;
  previousFiles: Map<string, GraphFile>;
  /** The records of reusing modules' files that are gone; present when any
   * file came or went. */
  removedFiles?: readonly GraphFile[];
  /** Each dependency-input module's stored input records. */
  dependencies: Map<string, ContextFile[]>;
  unreadable: ReadonlySet<string>;
  cacheableFailures: ReadonlySet<string>;
  /** Filled with each module's validated resolution scope. */
  resolutionScopes: Map<string, ReadonlySet<string>>;
  /** Filled with an analysis's own resolution of its scope or project, or
   * that its files were written with their decided links. */
  handedResolutions: Map<string, ResolutionResult | "written">;
  /** Each module's values for this run alone, by module id. */
  runStates: Map<string, Map<string, unknown>>;
  writeParsed: (file: GraphFile) => Promise<void>;
  batched: <T>(action: () => Promise<T>) => Promise<T>;
}
/** An analysis that runs beside others (indexer-overlap.ts). */
export interface Beside {
  /** Resolves when the modules before this one are stored. */
  readonly turn: Promise<void>;
  /** ProjectAnalysisContext.reservedMemory. */
  readonly reservedMemory: number;
}

/** The changed context files `module` owns or follows. */
const changedOwnContexts = (run: AnalysisRun, module: LanguageModule) =>
  run.changedContexts.filter((path) =>
    ownsContext(module, {
      path,
      ...(run.followedContexts.has(path) && {
        followedBy: run.followedContexts.get(path)!,
      }),
    }),
  );

/**
 * Whether `module` keeps its stored analysis without being run: it may
 * reuse it (the run's completion record, `reusing`), the run's settings
 * are those the stored graph was completed under (`settingsUnchanged`: a
 * toolchain route turned off leaves facts only a run can remove), what its
 * toolchain route gave, if it has one, still holds (`toolchainStands`: those
 * facts are not in the snapshot), no recorded input only it can check (`verifiedOnlyByModule`) unless, in a sync, it
 * says those still hold (`derivedInputsCurrent`), and none of its inputs
 * changed: its claimed files are the ones it had, none changed or is held,
 * no context it owns changed or failed, and no dependency input changed.
 * Its stored results and decisions then stand as its own reuse would give
 * them (an empty resolution scope), without reading its input. Another
 * module's edit does not reach it: every resolver reads other modules'
 * files for their paths at most (indexer-resolve-input.ts).
 */
async function unchangedModule(
  run: AnalysisRun,
  module: LanguageModule,
  claimed: readonly string[],
): Promise<boolean> {
  if (!run.reusing.has(module.id) || run.options.settingsUnchanged?.() !== true)
    return false;
  // Which files there are is something it reads.
  if (run.removedFiles && !module.readsOwnFilesOnly) return false;
  const claimedPaths = new Set(claimed);
  const old = run.oldFiles.filter((file) => file.module === module.id);
  if (
    old.length !== claimed.length ||
    old.some((file) => !claimedPaths.has(file.path)) ||
    claimed.some((path) => run.changed.has(path)) ||
    heldModulePaths(run.staging, module.id).length > 0 ||
    changedOwnContexts(run, module).length > 0 ||
    run.contexts.some(
      (file) => file.status === "failed" && ownsContext(module, file),
    )
  )
    return false;
  const setting = run.options.toolchains?.[module.id];
  const toolchain =
    setting !== undefined && setting !== false && setting !== null;
  if (toolchain && !(await run.options.toolchainStands?.(module.id)))
    return false;
  const recorded = run.dependencies.get(module.id) ?? [];
  // An input only the module can check (a lock it derived) needs its run,
  // unless a sync's module confirms it holds.
  if (
    verifiedOnlyByModule(recorded) &&
    !(await derivedInputsHold(run, module, recorded, toolchain))
  )
    return false;
  const checked = checkDependencyInputs(run.root, recorded, { retry: true });
  if (checked.changed.length) return false;
  if (checked.restamped) run.dependencies.set(module.id, checked.current);
  run.resolutionScopes.set(module.id, new Set());
  run.keptAccess.kept(module)?.keepAll();
  if (module.reportsAnalysisPath && claimed.length > 0)
    (run.report.analysisPaths ??= []).push({
      module: module.id,
      path: "reused",
    });
  count(`analyze.${module.id}.unchanged`);
  return true;
}

/**
 * Whether a sync's module confirms its recorded derived inputs still hold
 * (`derivedInputsCurrent`). An explicit index asks the package managers
 * again, so it runs the module; so does any answer but `true`. Where its
 * toolchain's key holds, they are asked as for an index that finds nothing
 * changed: the key has the sources they come from.
 */
async function derivedInputsHold(
  run: AnalysisRun,
  module: LanguageModule,
  recorded: readonly ContextFile[],
  toolchain: boolean,
): Promise<boolean> {
  if (
    (run.options.refreshDependencies !== false && !toolchain) ||
    !module.derivedInputsCurrent
  )
    return false;
  const kept = run.keptAccess.kept(module);
  try {
    const holds =
      (await module.derivedInputsCurrent({
        root: run.root,
        contextFiles: run.contexts.filter((file) => ownsContext(module, file)),
        recorded,
        fetchDependencies: run.options.fetchDependencies !== false,
        ...(toolchain ? { explicitIndex: { toolchain } } : {}),
        ...(kept ? { kept } : {}),
      })) === true;
    if (holds) count(`analyze.${module.id}.derivedInputsHold`);
    return holds;
  } catch {
    return false;
  }
}

/** Gives the store a module's decisions before its files. A wrong one is
 * reported where all are checked, after them. */
function takeDecided(
  { store, contexts, dependencies }: AnalysisRun,
  module: LanguageModule,
  decided: DecidedFiles,
): boolean {
  const sources = versionSources(module, contexts, dependencies.get(module.id));
  try {
    return store.takeDecided?.(module.id, decided, sources) ?? false;
  } catch {
    return false;
  }
}

/**
 * Each module's analysis runs in its own frame, so its input files and
 * results are released when it returns instead of lingering in the index
 * run's suspended frame through the remaining phases (C-2).
 *
 * `beside` others, only the module's own analysis runs before its turn: what
 * it reports, its validation and its writes wait, so they come in the order
 * they come in without it. Between files the thread then serves the others.
 */
export async function analyzeModule(
  run: AnalysisRun,
  module: LanguageModule,
  beside?: Beside,
): Promise<void> {
  const { root, store, options, report, staging, previousFiles } = run;
  const serveOthers = () => (beside ? setImmediate() : undefined);
  const kept = run.keptAccess.kept;
  const claimed = [...run.claims]
    .filter(([, owner]) => owner.id === module.id)
    .map(([path]) => path);
  if (await unchangedModule(run, module, claimed)) return;
  // A module that reads its input by path is handed no records: each is
  // read when a page of them is needed.
  const reader = module.readsAnalysisInput
    ? await analysisInput(store, staging, module.id, claimed)
    : undefined;
  // What changed since the facts the module may keep were read.
  const since = reader && run.keptAccess.factsSince(module, reader.held);
  // Only this module's records are decoded when the store can list them.
  const keeping = run.keptAccess.keptInput(module);
  // A light-input module is handed each unchanged record without its
  // symbols and links, and reads the complete ones it needs (`fullRecords`).
  const light =
    module.lightAnalysisInput === true &&
    !reader &&
    !keeping &&
    !!store.lightFilesAt &&
    !!store.filesAt;
  const setting = options.toolchains?.[module.id];
  const reuse = run.reusing.has(module.id);
  // Not where every file is decided again anyway, unless a session keeps the
  // records: those are of one sort.
  const scoped = reuse && !changedOwnContexts(run, module).length;
  const kinds =
    store.filesAt &&
    (setting === undefined || setting === false || setting === null) &&
    (scoped || keeping)
      ? module.analysisLinkKinds
      : undefined;
  /** Unchanged records may lack symbols or links. */
  const partial = light || !!kinds;
  const files = await stage(`analyze.${module.id}.input`, async () =>
    reader
      ? []
      : light
        ? await store.lightFilesAt!(claimed)
        : keeping
          ? await keptAnalysisInput(
              keeping,
              claimed,
              async (paths) => await store.filesAt!(paths, kinds),
              store.writeMark!(),
            )
          : store.filesAt && store.fileSummaries
            ? await store.filesAt(claimed, kinds)
            : (await store.files()).filter((file) => file.module === module.id),
  );
  count(
    `analyze.${module.id}.inputFiles`,
    reader ? reader.paths.length : files.length,
  );
  const pending = reader ? [] : [...heldRecords(staging, { only: module.id })];
  if (pending.length) {
    // A held file replaces its stored record; a new one joins in path
    // order, the order the store lists records in.
    const updatesByPath = new Map(pending.map((file) => [file.path, file]));
    for (const [index, file] of files.entries()) {
      files[index] = updatesByPath.get(file.path) ?? file;
      updatesByPath.delete(file.path);
    }
    if (updatesByPath.size) {
      files.push(...updatesByPath.values());
      files.sort((a, b) => compare(a.path, b.path));
    }
  }
  // A keepsInput module must not change its inputs in place; under the
  // test suite they are frozen in every run, session or not, after this
  // run's held records are merged in (C-55; review: a session run handed
  // the held records over unfrozen).
  if (module.keepsInput) guard(files);
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  // The input's paths and the held ones among them, in path order.
  const inputPaths = reader?.paths ?? files.map((file) => file.path);
  const inputSet = new Set(inputPaths);
  const heldPaths = reader
    ? inputPaths.filter((path) => reader.held.has(path))
    : pending.map((file) => file.path);
  const held = new Set(heldPaths);
  /** The files whose record in `filesByPath` is complete. */
  const whole = new Set(heldPaths);
  /** The complete records of these paths: a held one as parsed, else stored. */
  const fullRecords = async (paths: readonly string[]) => {
    const known = paths.filter((path) => whole.has(path));
    const stored = paths.filter((path) => !whole.has(path));
    const now = stored.length ? await read(() => store.filesAt!(stored)) : [];
    // What a module reads whole to decide it again is needed whole once more,
    // when its result is written.
    if (kinds)
      for (const file of now) {
        whole.add(file.path);
        filesByPath.set(file.path, file);
      }
    return [
      ...known
        .map((path) => filesByPath.get(path))
        .filter((file) => file !== undefined),
      ...now,
    ].sort((a, b) => compare(a.path, b.path));
  };
  /** The input records of a page of results, by path. */
  const recordsAt = async (page: readonly AnalyzedFile[]) =>
    reader
      ? new Map(
          (
            await reader.read(
              // A malformed item fails in the checks, in its turn.
              page
                .map((item) => (item as AnalyzedFile | undefined)?.path)
                .filter((path) => typeof path === "string"),
            )
          ).map((file) => [file.path, file]),
        )
      : partial
        ? new Map(
            (
              await fullRecords(
                page
                  .map((item) => (item as AnalyzedFile | undefined)?.path)
                  .filter((path) => typeof path === "string"),
              )
            ).map((file) => [file.path, file]),
          )
        : filesByPath;
  const oldPaths = new Set(
    run.oldFiles
      .filter((file) => file.module === module.id)
      .map((file) => file.path),
  );
  const ownContexts = run.contexts.filter((file) => ownsContext(module, file));
  let previousResultHashes: Map<string, string> | undefined;
  const releaseStoredResults = () => {
    if (previousResultHashes) return;
    const hashes = new Map<string, string>();
    for (const [index, file] of files.entries()) {
      hashes.set(file.path, contentHash(resultText(file.result)));
      // The store or an edited-file snapshot can still hold this record.
      const source = {
        ...file,
        result: {
          status: file.result.status,
          diagnostics: [],
          symbols: [],
          links: [],
        },
      };
      files[index] = source;
      filesByPath.set(file.path, source);
    }
    previousResultHashes = hashes;
  };
  let results: AnalysisResults;
  // A module that emits its results hands each over as it has it; they
  // are staged, and validated and written as returned ones are.
  const emits = module.emitsAnalysisResults === true;
  let emitting = emits;
  const staged = (file: AnalyzedFile) => {
    if (typeof file?.path !== "string")
      throw Error("Project analysis returned a duplicate or foreign file");
    stageResult(staging, module.id, file);
  };
  const emit = (file: AnalyzedFile) => {
    if (!emitting) throw Error("Analysis result emitted after the analysis");
    staged(file);
  };
  const reviseEmitted = (revise: (file: AnalyzedFile) => AnalyzedFile) => {
    if (!emitting) throw Error("Analysis results revised after the analysis");
    reviseStagedResults(staging, module.id, revise);
  };
  if (emits) clearResults(staging, module.id);
  clearDecisions(staging, module.id);
  const emitDecisions: ProjectAnalysisContext["emitDecisions"] = (
    file,
    decisions,
  ) => stageDecisions(staging, module.id, file, decisions);
  /** C-52: the failure a placeholder answer is written as, once one is seen. */
  let placeholderFailure: ParseResult | undefined;
  const previousInputs = run.dependencies.get(module.id) ?? [];
  const inputs = module.dependencyInputs
    ? createDependencyInputs(root, module.id, previousInputs)
    : undefined;
  // Inputs whose bytes are unchanged keep counting as unchanged however
  // their metadata moved; their records take the stamps they have now.
  const checkedInputs = checkDependencyInputs(root, previousInputs, {
    retry: true,
  });
  let analysisFailed = false;
  let scope: ReadonlySet<string> | undefined;
  let resolution: ResolutionResult | DecidedFiles | undefined;
  /** What the module reports while it runs, added to the report in turn. */
  const noted: Pick<IndexReport, "toolchains" | "notices" | "analysisPaths"> =
    {};
  const inTurn = async () => {
    await beside?.turn;
    const { toolchains, notices, analysisPaths } = noted;
    if (toolchains) (report.toolchains ??= []).push(...toolchains.splice(0));
    if (notices) (report.notices ??= []).push(...notices.splice(0));
    if (analysisPaths)
      (report.analysisPaths ??= []).push(...analysisPaths.splice(0));
  };
  try {
    if (ownContexts.some((file) => file.status === "failed"))
      throw Error("Project context could not be captured");
    const toolchain: ToolchainRequest | undefined =
      setting === undefined || setting === false || setting === null
        ? undefined
        : {
            root,
            setting,
            ...(module.id === "rust" && options.rustManifest !== undefined
              ? { rustManifest: options.rustManifest }
              : {}),
            ...(module.id === "rust" && options.rustAllFeatures
              ? { rustAllFeatures: options.rustAllFeatures }
              : {}),
            ...(options.scriptsSince === undefined
              ? {}
              : { scriptsSince: options.scriptsSince }),
            ...(options.inBackground ? { inBackground: true } : {}),
            ...(options.automatic ? { automatic: true } : {}),
            ...(options.rustNested ? { rustNested: options.rustNested } : {}),
            ...(module.id === "rust" && options.rustInputs !== undefined
              ? { rustInputs: options.rustInputs }
              : {}),
            workDir: options.toolchainDirectory ?? toolchainWorkDirectory(root),
            ...(options.toolsDirectory
              ? { toolsDir: options.toolsDirectory }
              : {}),
            environment: options.environment ?? process.env,
            ...(options.signal ? { signal: options.signal } : {}),
            note: (note) =>
              (noted.toolchains ??= []).push({ module: module.id, note }),
          };
    const output = await stage(`analyze.${module.id}`, () =>
      Promise.resolve(
        module.analyze!({
          projectId: store.projectId,
          root,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(kept(module) ? { kept: kept(module)! } : {}),
          ...(toolchain ? { toolchain } : {}),
          ...(inputs && { dependencyInputs: inputs }),
          files,
          ...(reader
            ? {
                input: {
                  paths: reader.paths,
                  read: reader.read,
                  readFacts: reader.readFacts,
                  ...(reader.atHand ? { atHand: true as const } : {}),
                  ...(since ? { since } : {}),
                },
              }
            : {}),
          ...(emits ? { emit, reviseEmitted } : {}),
          ...(module.emitsResolutions ? { emitDecisions } : {}),
          ...(partial ? { fullRecords } : {}),
          contextFiles: ownContexts,
          runState: runStateOf(run.runStates, module.id),
          otherFiles: [...run.claims]
            .filter(([, owner]) => owner.id !== module.id)
            .map(([path, owner]) => ({ path, module: owner.id }))
            .sort((a, b) => compare(a.path, b.path)),
          changedFiles: [...run.changed]
            .filter((path) => inputSet.has(path) || oldPaths.has(path))
            .sort(compare),
          // With a toolchain route on, the module decides whether its
          // stored analysis holds (Go compares the route's facts per file;
          // Rust's route analyses every file).
          ...(reuse
            ? {
                previousFiles: new Map(
                  heldPaths.flatMap((path) => {
                    const file = previousFiles.get(path);
                    return file ? [[path, file]] : [];
                  }),
                ),
                ...(run.removedFiles && {
                  removedFiles: run.removedFiles.filter(
                    (file) => file.module === module.id,
                  ),
                  previousOtherFiles: run.oldFiles
                    .filter((file) => file.module !== module.id)
                    .sort((a, b) => compare(a.path, b.path)),
                }),
                ...(store.analysisLinksAt && {
                  previousLinks: async (paths: ReadonlySet<string>) =>
                    await store.analysisLinksAt!(
                      module.id,
                      new Set(
                        [...paths].filter((path) => heldPaths.includes(path)),
                      ),
                    ),
                }),
              }
            : {}),
          changedContextFiles: [
            ...changedOwnContexts(run, module),
            ...checkedInputs.changed,
          ],
          firstIndex: !run.indexedBefore,
          ...(beside && { reservedMemory: beside.reservedMemory }),
          ...(options.fetchDependencies === false && {
            fetchDependencies: false,
          }),
          ...(options.refreshDependencies === false && {
            refreshDependencies: false,
          }),
          notice: (notice: ModuleNotice) =>
            (noted.notices ??= []).push({ module: module.id, ...notice }),
          ...(!module.parse &&
            !module.keepsInput &&
            !reader &&
            !light &&
            run.oldFiles.some((file) => file.module === module.id) && {
              releaseStoredResults,
            }),
          // A module with no files in this index has no path to report.
          ...(module.reportsAnalysisPath &&
            inputPaths.length > 0 && {
              notePath: (note: AnalysisPath) =>
                (noted.analysisPaths ??= []).push({
                  module: module.id,
                  ...note,
                }),
            }),
        }),
      ).finally(() => {
        emitting = false;
      }),
    );
    await inTurn();
    const returned = "files" in output ? output.files : output;
    // Returned results follow the emitted ones.
    if (emits) for (const file of returned) staged(file);
    results = emits
      ? emittedResults(staging, module.id)
      : returnedResults(returned);
    if ("resolutionFiles" in output) {
      scope = new Set(output.resolutionFiles);
      resolution = output.resolution;
      if (
        !reuse ||
        scope.size !== output.resolutionFiles.length ||
        [...scope].some((path) => !inputSet.has(path)) ||
        heldPaths.some((path) => !scope!.has(path)) ||
        results.paths().some((path) => !scope!.has(path))
      )
        throw Error("Invalid scoped project analysis");
    } else if ("resolution" in output) resolution = output.resolution;
    const seen = new Set<string>();
    const detail = `The ${module.id} module returned no result for this file (a defect in pymtheg, not a problem in this file; it is retried on the next index)`;
    let placeholders = 0;
    let named = 0;
    for (const page of results.pages()) {
      const records = await recordsAt(page);
      for (const item of page) {
        const file = inputSet.has(item.path)
          ? records.get(item.path)
          : undefined;
        if (!file || seen.has(item.path))
          throw Error("Project analysis returned a duplicate or foreign file");
        if (run.unreadable.has(item.path))
          throw Error("Project analysis cannot clean an unreadable source");
        checkForWrite(file.text, item.result);
        seen.add(item.path);
        if (placeholder(item.result)) placeholders++;
        else if (item.result.diagnostics[0]?.message === detail) named++;
        await serveOthers();
      }
    }
    // A file answered with the placeholder fails with a named cause, and
    // the report says which module did it (C-52).
    if (placeholders) {
      placeholderFailure = {
        ...failure(detail),
        failureKind: "transient" as const,
      };
      report.analysisErrors.push({
        module: module.id,
        message: `returned no result for ${placeholders + named} files`,
      });
    }
    // A validated scoped result keeps the stored results of the files it
    // does not name, as it does for a module with a parser (C-38).
    if (
      !module.parse &&
      inputPaths.some(
        (path) =>
          (!scope || scope.has(path)) &&
          !run.unreadable.has(path) &&
          !seen.has(path),
      )
    )
      throw Error(
        "Analyze-only modules must return every readable file in their analysis scope",
      );
  } catch (error) {
    await inTurn();
    // A source phase can reject with the caller's abort reason. Toolchain
    // diagnostics follow the module's normal report path.
    if (options.signal?.aborted && Object.is(error, options.signal.reason))
      throw error;
    if (error instanceof InstallationError) throw error;
    const detail = message(error);
    analysisFailed = true;
    scope = undefined;
    resolution = undefined;
    report.analysisErrors.push({ module: module.id, message: detail });
    placeholderFailure = undefined;
    results = returnedResults(
      inputPaths.map((path) => ({ path, result: failure(detail) })),
    );
  }
  if (inputs?.refreshed)
    run.dependencies.set(
      module.id,
      analysisFailed ? [] : dependencyRecords(inputs),
    );
  else if (checkedInputs.restamped)
    run.dependencies.set(module.id, checkedInputs.current);
  if (scope) run.resolutionScopes.set(module.id, scope);
  // The one place that decides how links are written: with their files, in a
  // first index whose module decided them all. A toolchain's answer changes a
  // link's data too, a scope's files are stored, and a file that is written as
  // failed has none of the symbols decided on: these come after the files.
  if (resolution && "decided" in resolution) {
    const written =
      !scope &&
      !setting &&
      !placeholderFailure &&
      takeDecided(run, module, resolution);
    run.handedResolutions.set(
      module.id,
      written
        ? "written"
        : decidedByLink(store.projectId, module.id, resolution),
    );
  } else if (resolution) run.handedResolutions.set(module.id, resolution);
  const differs = (file: GraphFile, result: ParseResult) => {
    const next = resultText(result);
    return previousResultHashes === undefined
      ? resultText(file.result) !== next
      : previousResultHashes.get(file.path) !== contentHash(next);
  };
  const reaches =
    scope && store.filesWithFacts ? module.reachedFiles : undefined;
  const stored = reaches && storedFacts(store, module.id);
  const before = await stored?.dataOf([...scope!]);
  await stage(`analyze.${module.id}.write`, () =>
    run.batched(async () => {
      // Each held file is written once: with its analysed result when the
      // module returned one, else as parsed. A scoped write therefore never
      // removes a still-valid derived symbol from an edited file between
      // parse and analysis (SQLite would clear incoming links that the
      // resolver has proved can be left alone).
      const analyzedPaths = new Set(results.paths());
      for (const path of heldPaths)
        if (!analyzedPaths.has(path))
          await run.writeParsed(heldRecord(staging, path)!);
      report.indexed += heldPaths.filter((path) =>
        analyzedPaths.has(path),
      ).length;
      for (const page of results.takePages()) {
        const records = await recordsAt(page);
        for (const answered of page) {
          const item =
            placeholderFailure && placeholder(answered.result)
              ? { path: answered.path, result: placeholderFailure }
              : answered;
          const file = records.get(item.path)!;
          // A held file is written whatever its result: nothing to compare.
          if (held.has(file.path) || differs(file, item.result)) {
            count(`analyze.${module.id}.filesChanged`);
            // A held file's parse failure is cacheable exactly when its
            // parse write would have recorded it.
            const parseFailure = held.has(file.path)
              ? run.cacheableFailures.has(file.path)
              : (await store.isParseFailure?.(file.path)) === true;
            await store.replaceFile(
              { ...file, result: item.result },
              !analysisFailed &&
                item.result.status === "failed" &&
                item.result.failureKind !== "transient" &&
                // Analyze-only modules may explicitly certify a file-local content
                // failure. Unclassified analysis failures are never cached.
                (item.result.failureKind === "content" ||
                  (file.result.status === "failed" && parseFailure)),
            );
          }
          report.analyzed++;
          await serveOthers();
        }
        // Written: the links are held for their decisions (HeldLinks), and
        // the parse is not needed beside them.
        releaseHeldAt(
          staging,
          page.map((file) => file.path),
        );
      }
    }),
  );
  if (stored) {
    const after = await stored.dataOf([...scope!]);
    const reached = await reaches(before!, after, stored);
    count(`analyze.${module.id}.filesReached`, reached.length);
    run.resolutionScopes.set(module.id, new Set([...scope!, ...reached]));
  }
  if (run.handedResolutions.get(module.id) === "written")
    store.decidedWritten!();
  releaseHeld(staging, { only: module.id });
  if (emits) clearResults(staging, module.id);
  for (const path of heldPaths) previousFiles.delete(path);
}
