// SPDX-License-Identifier: MIT
import { resolve } from "node:path";
import claims from "./claims.js";
import type {
  ToolchainRequest,
  AnalysisInput,
  AnalyzedFile,
  ContextFile,
  DerivedInputCheck,
  LanguageModule,
  ModuleNotice,
  ResolutionContext,
  ResolutionInput,
  ResolutionPage,
} from "../../types.js";
import type { Json } from "../../types.js";
import { macroUses } from "./macro-uses.js";
import { withMacroItems, withoutMacroItems } from "./toolchain-macro-items.js";
import { rustRoute } from "./toolchain-route.js";
import { parseRust } from "./parse.js";
import { parseInThreads } from "../../parse-pool.js";
import { synchronousStretch } from "../../sections.js";
import { count } from "../../work.js";
import { runRustPhase, type DecisionGroup } from "./phase-runner.js";
import { carryResident, dropResident, residentScoped } from "./resident.js";
import type { KeptState } from "../../session.js";
import { dropDecisions, rustFolder } from "./decisions-folder.js";
import { decisionsPath } from "./kept-decisions.js";
import {
  decisionGroups,
  linksOf,
  withoutDecisions,
} from "./decision-groups.js";
import {
  cargoInputs,
  resolutionInput,
  type RustAnalysisInput,
  type RustRecord,
} from "./index-input.js";
import {
  analyzeByTurn,
  ownLinks,
  sharedRecord,
  type TakeFile,
} from "./index-by-turn.js";
import { rustPhases } from "./index-phases.js";
import { rustDecisionOrder } from "./resolve.js";
import { movedOffsets } from "./incremental.js";
import { movedRecord, sameDecisions, storedDecisions } from "./moved-facts.js";
import {
  absentSources,
  cargoHome,
  dependencySources,
  openDependencySources,
  readsHold,
  sourcesPlace,
  type DependencySources,
} from "./dependency-source.js";
import { openLibraryImpls } from "./library-impls.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { usedDependencyFactsFolder } from "./dependency-cache.js";
import { knownDerivedLocks, withDerivedLocks } from "./cargo-derived-lock.js";
import { hostCargo } from "./cargo-run.js";
import { standardMacroFacts } from "./std-macro-facts.js";
import { shippedNeutralMacros } from "./std-macro-table.js";
import {
  type DependencyInputs,
  derivedInput,
  derivedStamp,
  retryNextRun,
} from "../../dependency-inputs.js";
import { contentHash } from "../../identity.js";
import { moduleVersion } from "../module-version.js";

export { analysisInput, type ToolchainDecisions } from "./index-input.js";
export { rustPhases } from "./index-phases.js";

// The leading number is a readable label; bumping it is no longer required.
const VERSION = moduleVersion("rust", "87");

/**
 * The Cargo contexts the phases read, with a lock derived beside every
 * workspace root that commits none. Analysis (given the checkout root)
 * fetches what Cargo's cache lacks and reports a failed fetch.
 */
async function rustContexts(
  contextFiles: Parameters<typeof cargoInputs>[0],
  analysis?: {
    root: string;
    signal?: AbortSignal | undefined;
    notice?: ((notice: ModuleNotice) => void) | undefined;
    fetch?: boolean | undefined;
    /** A sync: reuse the derived locks of unchanged Cargo files. */
    reuse?: boolean | undefined;
    inputs?: DependencyInputs | undefined;
    /**
     * The project's toolchain is trusted: only then is rustc asked for the
     * standard macro facts, and Cargo may run credential providers.
     */
    trusted?: boolean | undefined;
  },
) {
  const base = cargoInputs(contextFiles);
  const key = JSON.stringify(base.map((c) => [c.path, c.status, c.text]));
  // Resolve reads what this run's analysis derived; nothing outlives a run.
  if (!analysis && current?.key === key)
    return { contexts: current.contexts, resolutionChanged: false };
  const { contexts, notices } = await withDerivedLocks(
    base,
    cargoHome(process.env),
    analysis
      ? {
          cargo: hostCargo({
            root: analysis.root,
            trusted: analysis.trusted === true,
          }),
          fetch: analysis.fetch !== false,
          reuse: analysis.reuse === true,
          signal: analysis.signal,
        }
      : {},
  );
  for (const notice of notices) analysis?.notice?.(notice);
  // A failed fetch is tried again on the next run, whatever else changes;
  // the records are this run's, so a fetch that worked leaves none.
  if (analysis?.inputs) {
    analysis.inputs.entries.clear();
    analysis.inputs.refreshed = true;
    for (const notice of notices)
      for (const file of notice.files)
        retryNextRun(analysis.inputs, `${file}#cargo-fetch`);
  }
  // The Cargo resolution the analysis reads: a lock derived from the
  // registry cache can change while no Cargo file does, and so can which
  // locked packages' sources the cache holds (a fetch or a clean elsewhere,
  // with fetching off here); then the stored analysis no longer holds (no
  // previous record: unknown, so changed).
  // The locks are parsed again only when they change.
  const resolution = JSON.stringify(
    contexts.map((c) => [c.path, c.status, c.text]),
  );
  const home = cargoHome(process.env);
  let locks =
    current?.locks?.text === resolution && current.locks.home === home
      ? current.locks
      : undefined;
  const resolutionChanged = analysis?.inputs
    ? derivedInput(
        analysis.inputs,
        CARGO_RESOLUTION,
        resolutionDigest(
          resolution,
          (locks ??= {
            text: resolution,
            home,
            sources: dependencySources(contexts, home),
          }).sources,
          {
            fetch: analysis.fetch !== false,
            trusted: analysis.trusted === true,
          },
        ),
      )
    : true;
  // The installed toolchain's standard macro facts, asked with the checkout
  // root (a rustc outside it) and read by this run's later phases. Only a
  // trusted toolchain runs: a source-only index starts no rustc and reads
  // the pinned toolchain's shipped facts instead.
  const standardMacros = analysis
    ? analysis.trusted
      ? (
          await standardMacroFacts(
            { root: analysis.root, trusted: true },
            analysis.signal,
          )
        )?.neutral
      : [...shippedNeutralMacros]
    : current?.key === key
      ? current.standardMacros
      : undefined;
  current = {
    key,
    contexts,
    ...(locks ? { locks } : {}),
    ...(standardMacros ? { standardMacros } : {}),
  };
  return { contexts, resolutionChanged };
}
/** The derived input of the Cargo resolution a run reads. */
const CARGO_RESOLUTION = "#cargo-resolution";
/**
 * Its digest: the Cargo files as read, which locked packages' sources the
 * cache lacks, and the settings the run read them under (whether missing
 * packages are fetched, whether the toolchain is trusted).
 */
const resolutionDigest = (
  resolution: string,
  sources: DependencySources,
  settings: { fetch: boolean; trusted: boolean },
) =>
  contentHash(
    JSON.stringify([
      resolution,
      absentSources(sources, false).absent,
      settings.fetch,
      settings.trusted,
    ]),
  );
/**
 * What a run read from Cargo's cache (DependencyReads), kept by the session
 * after a full analysis that also made the resolution, which read all the
 * stored analysis rests on, and carried with what each later scoped run
 * read (`carryReads`). Kept, not stored: a scoped run reads less than
 * a cold index, and rows must not differ with what a run happened to read.
 * Saved for the next session on the store with the completion it belongs
 * to (session-saved.ts), and checked here like a kept one.
 */
const CARGO_SOURCES = "cargo-sources";
/**
 * The key the reads are kept under: this module's version and where it
 * found dependency sources (`sourcesPlace`). A list read under another
 * Cargo home names that home's files, so another session started with
 * another environment does not take it.
 */
const readsKey = () => `${VERSION}\u0000${sourcesPlace(process.env)}`;
type Reads = readonly (readonly [string, string])[];

/** Keeps what a full pass read: all the stored analysis rests on. */
function keepReads(
  kept: KeptState | undefined,
  output: { resolution?: unknown; dependencyReads?: Reads },
) {
  if (!kept || !output.resolution || !output.dependencyReads) return;
  const reads = [...output.dependencyReads];
  kept.set(CARGO_SOURCES, readsKey(), reads, { save: true });
  count("analyze.rust.dependencyReads", reads.length);
}

/**
 * After a run that analysed part of the project: the results it left as
 * stored rest on what the last run kept, its own on what it read (nothing,
 * for moved facts). Both are kept, each read with the identity it was
 * taken with, so a file changed since either read fails the check. When
 * the last run kept none, none is kept: unknown until a full pass.
 */
function carryReads(kept: KeptState | undefined, reads: Reads = []) {
  const previous = kept?.get(CARGO_SOURCES, readsKey()) as Reads | undefined;
  if (!previous) return;
  const known = new Set(previous.map((read) => read.join("\0")));
  kept!.set(
    CARGO_SOURCES,
    readsKey(),
    [...previous, ...reads.filter((read) => !known.has(read.join("\0")))],
    { save: true },
  );
}

/** Check the recorded resolution without asking Cargo. A sync skipping a
 * module during an edit also needs its session's proof of source reads. */
async function cargoResolutionHolds({
  root,
  contextFiles,
  recorded,
  fetchDependencies,
  explicitIndex,
  kept,
}: DerivedInputCheck): Promise<boolean> {
  const derived = recorded.filter((entry) =>
    entry.dependency?.stamp.startsWith(derivedStamp("")),
  );
  if (derived.length !== 1 || derived[0]!.path !== CARGO_RESOLUTION)
    return false;
  const resolutionStamp = derived[0]!.dependency!.stamp;
  const reads = kept?.get(CARGO_SOURCES, readsKey()) as Reads | undefined;
  if (!explicitIndex && (!reads || !readsHold(reads))) return false;
  const trusted = explicitIndex?.toolchain ?? false;
  const home = cargoHome(process.env);
  const contexts = await knownDerivedLocks(
    cargoInputs(contextFiles),
    home,
    hostCargo({ root, trusted }),
    fetchDependencies,
  );
  if (!contexts) return false;
  const resolution = JSON.stringify(
    contexts.map((c) => [c.path, c.status, c.text]),
  );
  const holds =
    resolutionStamp ===
    derivedStamp(
      resolutionDigest(resolution, dependencySources(contexts, home), {
        fetch: fetchDependencies,
        trusted,
      }),
    );
  // Kept for the next sync: the stored analysis still rests on these reads.
  if (holds && reads)
    kept!.set(CARGO_SOURCES, readsKey(), reads, { save: true });
  return holds;
}

let current:
  | {
      key: string;
      contexts: ReturnType<typeof cargoInputs>;
      /** The contexts' locks as parsed, with the Cargo home they name. */
      locks?: { text: string; home: string; sources: DependencySources };
      standardMacros?: string[];
    }
  | undefined;

/** The locked dependency sources the phases may read. */
async function sourcesFor(
  contexts: ReturnType<typeof cargoInputs>,
  root: string | undefined,
) {
  await prepareDependencyParser();
  const factsFolder = await usedDependencyFactsFolder(root);
  // The toolchain's facts go with the contexts this run derived them for.
  // So do their parsed locks.
  const { standardMacros, locks } =
    current?.contexts === contexts ? current : {};
  const home = cargoHome(process.env);
  return {
    ...(locks?.home === home
      ? locks.sources
      : dependencySources(contexts, home)),
    ...(factsFolder ? { factsFolder } : {}),
    ...(standardMacros ? { standardMacros } : {}),
  };
}

const rust: LanguageModule = {
  ...claims,
  version: VERSION,
  incrementalAnalysis: true,
  readsOwnFilesOnly: true,
  // Its unscoped resolution input is read a page of files at a time and
  // sent on to the resolve worker, never held whole by this thread.
  readsResolutionInput: true,
  // Records a failed dependency fetch, so the next run retries it.
  dependencyInputs: true,
  // Read by path: without the toolchain route only the facts are read, as
  // text, and decoded where the phase runs (no source text, no deep clone).
  readsAnalysisInput: true,
  // The full pass's results come back from the worker a page at a time and
  // are handed over as they arrive, never decoded whole on this thread.
  emitsAnalysisResults: true,
  analyzesApart: true,
  // Its decisions go back grouped by file, a page of files at a time, so the
  // main thread's write never holds them all.
  emitsResolutions: true,
  parse: parseRust,
  // A file's parse depends on its text alone, so many files are parsed on
  // worker threads, each loading this parse.
  parseMany: (sources, signal) =>
    parseInThreads(
      new URL("./parse.js", import.meta.url),
      "parseRust",
      sources,
      signal,
    ),
  // A sync with no Rust change skips the analysis while the Cargo
  // resolution it reads still holds.
  derivedInputsCurrent: cargoResolutionHolds,
  async analyze({
    projectId,
    root,
    files: given,
    input,
    contextFiles,
    signal,
    previousFiles,
    previousLinks,
    changedFiles,
    changedContextFiles,
    toolchain,
    notice,
    fetchDependencies,
    refreshDependencies,
    dependencyInputs,
    linkProgress,
    emit,
    emitDecisions,
    kept,
    reservedMemory,
  }) {
    // A caller with records at hand (not the indexer) passes them as `files`.
    if (!(input ? input.paths.length : given.length)) return [];
    // C-43: the toolchain route reads source text, so it reads whole records.
    let files = !input ? given : toolchain ? await input.read(input.paths) : [];
    // An earlier run's items are not this parse's: the route finds them again.
    if (toolchain)
      files = files.map((file) => ({
        ...file,
        result: withoutMacroItems(file.result),
      }));
    const checkout = root ?? toolchain?.root;
    let resolved: ReturnType<typeof rustContexts> | undefined;
    const resolvedContexts = () =>
      (resolved ??= rustContexts(
        contextFiles,
        checkout === undefined
          ? undefined
          : {
              root: checkout,
              signal,
              notice,
              fetch: fetchDependencies,
              reuse: refreshDependencies === false,
              inputs: dependencyInputs,
              trusted: toolchain !== undefined,
            },
      ));
    // C-43: the opt-in toolchain route's answers, joined to the parsed links.
    // Whether a pass with the toolchain is to follow over these sources: a
    // sync that puts the route off has none.
    let followed = false;
    const askRoute = (request: ToolchainRequest) =>
      rustRoute(
        {
          ...request,
          note: (note) => {
            followed ||=
              (note as { status?: Json }).status === "stale" &&
              request.rustRefresh?.mode !== "defer";
            request.note(note);
          },
        },
        projectId,
        files,
        contextFiles,
        async (sysroot) => {
          const sources = await sourcesFor(
            (await resolvedContexts()).contexts,
            checkout,
          );
          return openLibraryImpls(openDependencySources(sources), sysroot);
        },
      );
    // Without a mode the toolchain's programs run where nothing is cached.
    const route =
      toolchain &&
      (await (toolchain.pass && !toolchain.rustRefresh
        ? toolchain.pass(() => askRoute(toolchain))
        : askRoute(toolchain)));
    if (route) files = files.map((file) => withMacroItems(file, route.items));
    const { contexts, resolutionChanged } = await resolvedContexts();
    // A changed manifest, lock or Cargo configuration, or a different Cargo
    // resolution of the same files (a lock derived from a changed registry
    // cache), leaves no stored analysis standing.
    const contextsChanged = changedContextFiles.length > 0 || resolutionChanged;
    // C-36: one edited file whose facts only moved keeps its stored
    // analysis and decisions, moved with it (moved-facts.ts).
    const [path] = changedFiles;
    const previous = path === undefined ? undefined : previousFiles?.get(path);
    if (
      !toolchain &&
      previous &&
      previousLinks &&
      changedFiles.length === 1 &&
      previousFiles?.size === 1 &&
      !contextsChanged
    ) {
      const parsed = (
        input ? await input.read([path!]) : given.filter((f) => f.path === path)
      )[0];
      const record = parsed && movedRecord(previous.result, parsed.result);
      const decisions = record
        ? storedDecisions(
            await previousLinks(new Set([path!])),
            movedOffsets(previous.result, record),
          )
        : undefined;
      const declined = !record
        ? "record"
        : decisions?.resolutions.length !== record.links.length
          ? "stored-links"
          : !sameDecisions(record, decisions)
            ? "decisions"
            : undefined;
      if (declined) count(`analyze.rust.movedFactsDeclined.${declined}`);
      else {
        count("analyze.rust.scopedMovedFacts");
        if (kept && input?.since)
          await carryResident(kept, projectId, input.since);
        carryReads(kept);
        return {
          files: [{ path: path!, result: record! }],
          resolutionFiles: [path!],
          resolution: {
            resolutions: decisions!.resolutions,
            links: decisions!.derived,
            missingLinkReason: "analysis-resolution-disagreement",
          },
        };
      }
    }
    // C-36: an edit the indexer can compare with the previous records is
    // analysed in scope. In a session that may keep a program, in a process
    // it keeps with every file's facts (resident.ts): only the changed
    // facts are read.
    const scoped = !toolchain && !!previousFiles?.size && !contextsChanged;
    const since = input?.since;
    const resident =
      scoped && input && since && kept?.programBytes !== undefined
        ? { kept: kept as KeptState & { programBytes: number }, input, since }
        : undefined;
    // A cold index's facts go to the worker a page at a time, so this thread,
    // which may be analysing another language, never holds them all.
    const paged = !!signal && !!input && !toolchain && !scoped;
    const facts =
      input && !toolchain && !resident && !paged
        ? await input.readFacts(input.paths)
        : undefined;
    let context: RustAnalysisInput = {
      ...(facts ? { facts } : {}),
      projectId,
      files: files.map(({ path, module, result }) => {
        const answers = route?.answers.get(path);
        const localAnswers = route?.localAnswers.get(path);
        const libraries = route?.libraryAnswers.get(path);
        const traces = route?.traces.get(path);
        // Design B: the trace rides along, transient, removed by the decision.
        const trace = (index: number) =>
          traces?.has(index)
            ? { tcTrace: traces.get(index) as unknown as Json }
            : {};
        return {
          path,
          module,
          result:
            answers || libraries
              ? {
                  ...result,
                  links: result.links.map((link, index) =>
                    answers?.has(index)
                      ? {
                          ...link,
                          data: {
                            ...((link.data ?? {}) as Record<string, Json>),
                            tc: answers.get(index)!,
                            ...(localAnswers?.has(index)
                              ? { tcLocal: true }
                              : {}),
                            ...trace(index),
                          },
                        }
                      : libraries?.has(index)
                        ? {
                            ...link,
                            data: {
                              ...((link.data ?? {}) as Record<string, Json>),
                              // D24: the toolchain's library answer.
                              tcl: libraries.get(index)! as unknown as Json,
                              ...trace(index),
                            },
                          }
                        : link,
                  ),
                }
              : result,
        };
      }),
      contextFiles: contexts,
      dependencySources: await sourcesFor(contexts, checkout),
      ...(route
        ? {
            toolchain: {
              rustAnalyzer: route.rustAnalyzer,
              configuration: route.configuration,
              functionTraces: Object.fromEntries(route.functionTraces),
              ...(route.switchedOff.size
                ? { switchedOff: Object.fromEntries(route.switchedOff) }
                : {}),
              ...(route.builds ? { builds: route.builds } : {}),
              ...(route.allFeaturesBuilds
                ? { allFeaturesBuilds: route.allFeaturesBuilds }
                : {}),
              ...(route.configurations
                ? { configurations: Object.fromEntries(route.configurations) }
                : {}),
              ...(route.fileConditions?.size
                ? { fileConditions: Object.fromEntries(route.fileConditions) }
                : {}),
              macroUses: macroUses(files),
              ...(route.whyOff ? { whyOff: route.whyOff } : {}),
              ...(route.nestedConfigurations
                ? { nestedConfigurations: route.nestedConfigurations }
                : {}),
            },
          }
        : {}),
    };
    // A changed manifest, lockfile, Cargo configuration or Cargo resolution,
    // and any edit the indexer cannot compare with a previous record, use
    // the full pass. So does the toolchain route (C-27, C-43): its answers
    // come from a full rust-analyzer run of the snapshot.
    count("analyze.rust.previousFiles", previousFiles?.size ?? 0);
    if (scoped) {
      const request = {
        ...context,
        scope: [...previousFiles.keys()],
        previous: [...previousFiles.values()].map(
          ({ path, module, result }) => ({ path, module, result }),
        ),
      };
      if (resident) {
        const answer = await residentScoped(
          resident.kept,
          projectId,
          { ...resident.input, since: resident.since },
          request,
          signal,
        );
        if (answer.scoped) {
          count("analyze.rust.lookupCuts", answer.cuts);
          if (answer.keptSetupReused) count("analyze.rust.keptSetupReused");
          if (answer.checkSetupReused) count("analyze.rust.checkSetupReused");
          count("analyze.rust.scopedFiles", answer.scope.length);
          count("analyze.rust.nameTextsRead", answer.nameTextsRead);
          count("analyze.rust.setupsMade", answer.setupsMade);
          if (answer.isomorphic) count("analyze.rust.isomorphicScopes");
          carryReads(kept, answer.dependencyReads);
          return {
            files: answer.files,
            resolutionFiles: [...answer.scope],
            resolution: answer.resolution,
          };
        }
        // The kept process has ended: the full pass runs as a cold one,
        // over every file's facts.
        count(`analyze.rust.fullPass.${answer.reason}`);
        context = { ...context, facts: await input!.readFacts(input!.paths) };
      } else {
        const output = signal
          ? await runRustPhase(
              { phase: "analyzeScoped", context: request },
              signal,
            )
          : rustPhases.analyzeScoped(request);
        count("analyze.rust.lookupCuts", output.cuts);
        if (output.scoped) {
          if (output.checkSetupReused) count("analyze.rust.checkSetupReused");
          count("analyze.rust.scopedFiles", output.scope.length);
          count("analyze.rust.nameTextsRead", output.nameTextsRead);
          count("analyze.rust.setupsMade", output.setupsMade);
          if (output.isomorphic) count("analyze.rust.isomorphicScopes");
          carryReads(kept, output.dependencyReads);
          return {
            files: output.files,
            resolutionFiles: [...output.scope],
            resolution: output.resolution,
          };
        }
        count(`analyze.rust.fullPass.${output.reason}`);
        keepReads(kept, output);
        return output.resolution
          ? { files: output.files, resolution: output.resolution }
          : output.files;
      }
    }
    // The pass that follows takes this one's decisions. It is an index run of
    // its own, with a staging of its own, so they wait in a file
    // (kept-decisions.ts).
    const decisionsFolder = toolchain && rustFolder(resolve(toolchain.workDir));
    await dropResident(kept, projectId);
    // What this run took is let go: the full pass starts from a collected heap.
    kept?.release();
    signal?.throwIfAborted();
    // Facts this thread holds are analysed where they are, unless another
    // language's analysis needs the thread meanwhile. A cancel then ends the
    // whole graph worker, as it does in Go's analysis (sections.ts).
    const here = paged && input.atHand && reservedMemory === undefined;
    if (here) {
      count("analyze.rust.atHand");
      const records = await input.read(input.paths);
      context = {
        ...context,
        files: records.map(({ path, module, result }) => ({
          path,
          module,
          result,
        })),
      };
    }
    if (decisionsFolder) {
      const path = decisionsPath(
        decisionsFolder,
        VERSION,
        projectId,
        files,
        contexts,
        context.dependencySources!,
      );
      if (route) context.keptDecisions = path;
      else if (followed) context.keepDecisions = path;
    }
    // With no pass after it that asks for all decisions at once, each file's
    // are handed over at its turn. A worker beside another language's analysis
    // would wait for this thread at each page: it takes all facts at once,
    // which are no more than this thread holds as objects.
    if (
      paged &&
      emit &&
      emitDecisions &&
      !decisionsFolder &&
      (here || !input.atHand) &&
      !rustDecisionOrder.permute
    ) {
      count("analyze.rust.byTurn");
      const take: TakeFile = (file, path, decisions) => {
        if (file) emit(file);
        if (decisions.resolutions.length || decisions.links.length)
          emitDecisions(path, decisions);
      };
      const { projectId, contextFiles, dependencySources } = context;
      const project = {
        projectId,
        contextFiles,
        ...(dependencySources ? { dependencySources } : {}),
      };
      const records = context.files;
      const done = here
        ? synchronousStretch(() =>
            analyzeByTurn(
              { ...project, files: records.map(sharedRecord) },
              (index) => ownLinks(records[index]!),
              take,
              linkProgress,
            ),
          )
        : await runRustPhase(
            { phase: "analyzeByTurn", context: { ...project, files: [] } },
            signal,
            sharedPages(input),
            {
              linkProgress,
              onFiles: (page) => {
                for (const file of page as AnalyzedFile[]) emit(file);
              },
              onDecisions: groupsTo(emitDecisions),
              ownLinks: async (from) =>
                (
                  await input.read(input.paths.slice(from, from + OWN_PAGE))
                ).map((record) => JSON.stringify(ownLinks(record))),
            },
          );
      count("analyze.rust.lookupCuts", done.cuts);
      keepReads(kept, { resolution: true, ...done });
      return {
        files: [],
        resolution: {
          resolutions: [],
          links: [],
          missingLinkReason: "analysis-resolution-disagreement",
        },
      };
    }
    const emitGroups = emitDecisions && groupsTo(emitDecisions);
    const inWorker = !!signal && !here;
    let output: ReturnType<typeof rustPhases.analyze>;
    try {
      output = inWorker
        ? await runRustPhase(
            {
              phase: "analyze",
              context,
              ...(emit ? { pagedFiles: true } : {}),
              ...(emitGroups ? { pagedDecisions: true } : {}),
            },
            signal,
            paged ? factPages(input) : undefined,
            {
              linkProgress,
              onFiles: emit
                ? (page) => {
                    for (const file of page as AnalyzedFile[]) emit(file);
                  }
                : undefined,
              onDecisions: emitGroups,
            },
          )
        : synchronousStretch(() => rustPhases.analyze(context, linkProgress));
    } finally {
      // Used, or of no more use.
      if (decisionsFolder && !followed) dropDecisions(decisionsFolder);
    }
    count("analyze.rust.lookupCuts", output.cuts);
    if (output.decisionsTaken) count("analyze.rust.decisionsTaken");
    // They let a later sync skip this module, which none does with a toolchain.
    if (!toolchain) keepReads(kept, output);
    if (toolchain && output.toolchain)
      toolchain.note({
        status: "merged",
        decided: output.toolchain.counts,
        disagreements: output.toolchain.disagreements,
      });
    let { resolution } = output;
    if (!resolution) return output.files;
    // A worker's came by file already.
    if (emitGroups && !inWorker) {
      emitGroups(decisionGroups(linksOf(projectId, output.files), resolution));
      resolution = withoutDecisions(resolution);
    }
    return { files: output.files, resolution };
  },
  async resolve({
    projectId,
    files,
    contextFiles,
    symbols,
    links,
    signal,
    resolutionFiles,
    input: paged,
    emitDecisions,
    root,
  }) {
    if (paged)
      return await resolvePaged(
        projectId,
        contextFiles,
        paged,
        signal,
        root,
        emitDecisions,
      );
    if (!links.length) return [];
    const { contexts } = await rustContexts(contextFiles);
    if (resolutionFiles) {
      // The scoped analysis proved these decisions with this exact input:
      // every stored record's links and symbols, ordered by the phase.
      // Without declared scoped link kinds the indexer passes whole records.
      const records = files as readonly Partial<RustRecord>[];
      if (records.some((file) => !file.result?.symbols))
        throw Error("Rust scoped resolution needs whole file records");
      const input = {
        ...resolutionInput(
          projectId,
          (records as readonly RustRecord[]).map(
            ({ path, module, result }) => ({ path, module, result }),
          ),
          contexts,
          await sourcesFor(contexts, root),
        ),
        scope: [...resolutionFiles],
      };
      const output = signal
        ? await runRustPhase({ phase: "resolve", context: input }, signal)
        : rustPhases.resolve(input);
      count("resolve.rust.decisionFiles", resolutionFiles.size);
      count("resolve.rust.lookupCuts", output.cuts);
      if (output.decisionCuts)
        throw Error("Rust scoped resolution met a lookup cycle after analysis");
      return output.result;
    }
    // Parsed drafts and raw source text are not consumed by the resolver.
    const input = {
      projectId,
      contextFiles: contexts,
      dependencySources: await sourcesFor(contexts, root),
      files: files
        .filter((file) => file.module === "rust")
        .map(({ path, module, result }) => {
          const { status, diagnostics, data } = result;
          return {
            path,
            module,
            result: {
              status,
              diagnostics,
              ...(data === undefined ? {} : { data }),
            },
          };
        }),
      symbols: symbols.filter((symbol) => symbol.module === "rust"),
      links,
    };
    const output = signal
      ? await runRustPhase({ phase: "resolve", context: input }, signal)
      : rustPhases.resolve(input);
    count("resolve.rust.decisionFiles", input.files.length);
    count("resolve.rust.lookupCuts", output.cuts);
    return output.result;
  },
};
export default rust;

/** Hands groups of decisions over one file at a time. */
const groupsTo =
  (emitDecisions: NonNullable<ResolutionContext["emitDecisions"]>) =>
  (groups: DecisionGroup[]) => {
    for (const { file, resolutions, links } of groups)
      emitDecisions(file, { resolutions, links });
  };

/** Files' facts read and sent to the analysis worker at a time. */
const FACT_PAGE = 256;
/** The analysis input's facts, in path order, as the worker takes them. */
async function* factPages(input: AnalysisInput) {
  for (let start = 0; start < input.paths.length; start += FACT_PAGE)
    yield {
      facts: await input.readFacts(input.paths.slice(start, start + FACT_PAGE)),
    };
}

/** Files whose own links are read and sent to the analysis worker at a time. */
const OWN_PAGE = 32;
/** The analysis input's records without the links only their file reads, as
 * text, in path order. */
async function* sharedPages(input: AnalysisInput) {
  for (let start = 0; start < input.paths.length; start += OWN_PAGE)
    yield {
      records: (
        await input.read(input.paths.slice(start, start + OWN_PAGE))
      ).map((record) => JSON.stringify(sharedRecord(record))),
    };
}

/** One page of resolution input as the resolve phase takes it. */
const phasePart = (page: ResolutionPage) => ({
  files: page.files.map(({ path, module, result }) => {
    const { status, diagnostics, data } = result;
    return {
      path,
      module,
      result: { status, diagnostics, ...(data === undefined ? {} : { data }) },
    };
  }),
  symbols: page.symbols,
  links: page.links,
});

/**
 * The unscoped resolution, its input read a page of files at a time. In a
 * worker each page is sent on as it is read; inline, the pages are joined.
 * Either way the phase takes the same lists as from whole input: its own
 * order (C-24) sorts them by path and position. As with whole input, a
 * module with no parsed links decides nothing and reads no Cargo context:
 * pages are held back until the first one with a link.
 */
async function resolvePaged(
  projectId: string,
  contextFiles: readonly ContextFile[],
  paged: ResolutionInput,
  signal: AbortSignal | undefined,
  root: string | undefined,
  emitDecisions?: ResolutionContext["emitDecisions"],
) {
  const emitGroups = emitDecisions && groupsTo(emitDecisions);
  // Pages are taken with `next()`: leaving a `for await` loop early would
  // close the reader, and the pages after the first link would be lost.
  const pages = paged.pages();
  const held: ResolutionPage[] = [];
  let files = 0;
  for (;;) {
    const next = await pages.next();
    if (next.done) break;
    held.push(next.value);
    files += next.value.files.length;
    if (next.value.links.length) break;
  }
  if (!held.some((page) => page.links.length)) return [];
  const { contexts } = await rustContexts(contextFiles);
  const base = {
    projectId,
    contextFiles: contexts,
    dependencySources: await sourcesFor(contexts, root),
  };
  async function* parts() {
    while (held.length) yield phasePart(held.shift()!);
    for (;;) {
      const next = await pages.next();
      if (next.done) return;
      files += next.value.files.length;
      yield phasePart(next.value);
    }
  }
  let output: ReturnType<typeof rustPhases.resolve>;
  if (signal)
    output = await runRustPhase(
      {
        phase: "resolve",
        context: { ...base, files: [], symbols: [], links: [] },
        ...(emitDecisions ? { pagedDecisions: true } : {}),
      },
      signal,
      parts(),
      { onDecisions: emitGroups },
    );
  else {
    const input = {
      ...base,
      files: [] as ReturnType<typeof phasePart>["files"],
      symbols: [] as ResolutionPage["symbols"],
      links: [] as ResolutionPage["links"],
    };
    for await (const part of parts()) {
      for (const file of part.files) input.files.push(file);
      for (const symbol of part.symbols) input.symbols.push(symbol);
      for (const link of part.links) input.links.push(link);
    }
    output = rustPhases.resolve(input);
    // Emitted by file as from a worker, so the main thread's write reads
    // a page of decisions at a time either way.
    if (emitGroups) {
      emitGroups(decisionGroups(input.links, output.result));
      output = { ...output, result: withoutDecisions(output.result) };
    }
  }
  count("resolve.rust.decisionFiles", files);
  count("resolve.rust.lookupCuts", output.cuts);
  return output.result;
}
