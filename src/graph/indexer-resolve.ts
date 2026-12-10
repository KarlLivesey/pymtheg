// SPDX-License-Identifier: MIT
// One module's project resolution: its freshly read input, the validation of
// what it returned and the write of its analysis.
import { referencedSymbols, resolutionFacts } from "./analysis.js";
import type { IndexOptions, IndexReport } from "./indexer.js";
import {
  filesAt,
  message,
  needsContext,
  parsedLinks,
  read,
  runStateOf,
  summaries,
  StorageRead,
} from "./indexer-common.js";
import type { KeptAccess } from "./indexer-kept.js";
import { runResolve } from "./indexer-resolve-input.js";
import { validateAndWritePages } from "./indexer-resolve-pages.js";
import {
  allStagedDecisions,
  clearDecisions,
  stageDecisions,
  stagedDecisionTotals,
  type ParseStaging,
} from "./indexer-staging.js";
import type {
  AddedLink,
  ContextFile,
  GraphFile,
  LinkResolution,
  GraphStorage,
  LanguageModule,
  ResolutionResult,
  ValidatedAnalysis,
} from "./types.js";
import { count, stage } from "./work.js";

/** What a module's resolution reads from its index run. */
export interface ResolutionRun {
  /** The project root on disk (`ResolutionContext.root`). */
  root?: string;
  store: GraphStorage;
  options: IndexOptions;
  report: IndexReport;
  keptAccess: KeptAccess;
  contexts: readonly ContextFile[];
  dependencies: ReadonlyMap<string, readonly ContextFile[]>;
  resolutionScopes: ReadonlyMap<string, ReadonlySet<string>>;
  /** An analysis's own resolution of its scope or project, by module. */
  handedResolutions: ReadonlyMap<string, ResolutionResult>;
  /** Each module's values for this run alone, by module id. */
  runStates: Map<string, Map<string, unknown>>;
  /** The modules that own at least one stored file, after analysis. */
  modules: ReadonlySet<string>;
  batched: <T>(action: () => Promise<T>) => Promise<T>;
  /** Where a module's emitted decisions wait for the paged write. */
  staging?: ParseStaging;
}

/**
 * Resolution reads the graph afresh for each module and keeps nothing
 * between modules: no whole-graph copy outlives the module that needs it.
 * A module's input is its own: records from a store that declares
 * independent reads, a deep copy otherwise. Its mutations cannot reach the
 * indexer, the store or the next module (C-2).
 */
export async function resolveModule(
  run: ResolutionRun,
  module: LanguageModule,
): Promise<void> {
  const { store, options, report } = run;
  const ownContexts = run.contexts.filter((file) =>
    needsContext(module, file.path),
  );
  let result: ResolutionResult = { resolutions: [], links: [] };
  const versionSources = new Set(
    [
      ...ownContexts,
      ...(run.dependencies.get(module.id) ?? []).filter(
        (file) => file.hash && file.path.endsWith("/package.json"),
      ),
    ]
      .filter((file) => file.status === "clean")
      .map((file) => file.path),
  );
  // The validated write, when the store takes one: the links read once
  // for validation are the links the write compares against.
  let prepared: ValidatedAnalysis | undefined;
  const scope = run.resolutionScopes.get(module.id);
  try {
    if (
      ownContexts.some((file) => file.status === "failed") ||
      report.analysisErrors.some((error) => error.module === module.id)
    )
      throw Error("Project analysis/context is incomplete");
    // A module with no stored file can only return an empty result:
    // every resolution names one of its parsed links and every added
    // link one of its files. Its resolver is not handed the whole graph.
    const owns = run.modules.has(module.id);
    if (scope?.size === 0) return;
    // An analysis that already resolved its scope, or the whole project,
    // hands that over; it is validated and written like a returned one.
    const handed = run.handedResolutions.get(module.id);
    if (handed) count(`resolve.${module.id}.handedOver`);
    // Decisions a module emits by file wait in the run's staging.
    const staging = run.staging;
    if (staging) clearDecisions(staging);
    const emitDecisions = staging
      ? (
          file: string,
          decisions: {
            resolutions: LinkResolution[];
            links: AddedLink[];
          },
        ) => stageDecisions(staging, file, decisions)
      : undefined;
    const output = handed
      ? handed
      : owns
        ? await runResolve(
            module,
            store,
            ownContexts,
            options.signal,
            scope,
            run.keptAccess.kept(module),
            run.keptAccess.keptInput(module),
            emitDecisions,
            run.root,
            runStateOf(run.runStates, module.id),
          )
        : [];
    const emitted = staging
      ? stagedDecisionTotals(staging)
      : { resolutions: 0, links: 0 };
    count(
      `resolve.${module.id}.resolutions`,
      emitted.resolutions +
        (Array.isArray(output)
          ? output.length
          : ((output as ResolutionResult).resolutions?.length ?? 0)),
    );
    result = Array.isArray(output)
      ? { resolutions: output, links: [] }
      : (output as ResolutionResult);
    // An unscoped, well-formed result is validated and written a page of
    // files at a time where the store reads links by path. A malformed one
    // takes the whole check below, which reports it in its own order.
    if (
      !scope &&
      owns &&
      store.analysisLinksAt &&
      store.symbolReferences &&
      store.analysisLinks &&
      referencedSymbols(result)
    ) {
      const paths = (await read(() => summaries(store)))
        .filter((file) => file.module === module.id)
        .map((file) => file.path);
      await validateAndWritePages(
        store,
        module.id,
        paths,
        result,
        // A library version must come from a context file this module read.
        (path) => versionSources.has(path),
        run.batched,
        emitted.resolutions || emitted.links ? staging : undefined,
      );
      return;
    }
    // A store that cannot take pages checks emitted decisions whole.
    if (staging && (emitted.resolutions || emitted.links)) {
      const all = allStagedDecisions(staging);
      result = {
        ...result,
        resolutions: [...all.resolutions, ...result.resolutions],
        links: [...all.links, ...result.links],
      };
    }
    // Only files that receive added links are kept for validation. (Not
    // getFile: the command layer counts those calls as inventory progress.)
    const wanted = new Set<string>();
    try {
      for (const added of result.links)
        if (typeof added?.file === "string") wanted.add(added.file);
    } catch {
      // A malformed result: resolutionFacts reports it, in its own order.
    }
    if (scope && [...wanted].some((path) => !scope.has(path)))
      throw Error("Project resolution returned a link outside its scope");
    const needed = new Map<string, GraphFile>();
    if (wanted.size)
      for (const file of await read(() => filesAt(store, [...wanted])))
        needed.set(file.path, file);
    // Validation reads only the symbols the result names, by id.
    const ids = store.symbolReferences ? referencedSymbols(result) : undefined;
    const symbols = owns
      ? await stage(`resolve.${module.id}.validationInput`, () =>
          ids
            ? read(() => store.symbolReferences!(ids))
            : read(() => store.findSymbols()),
        )
      : [];
    // Every link of the module when the store can take a validated
    // result; resolutionFacts reads only the parsed ones.
    const validated = !!scope || !!store.analysisLinks;
    const current = await stage(`resolve.${module.id}.validationInput`, () =>
      read(() =>
        scope
          ? store.analysisLinksAt!(module.id, scope)
          : validated
            ? store.analysisLinks!(module.id)
            : parsedLinks(store, module.id),
      ),
    );
    const desired = await stage(`resolve.${module.id}.validate`, () =>
      resolutionFacts(
        store.projectId,
        module.id,
        result,
        (path) => needed.get(path),
        symbols,
        current,
        // A library version must come from a context file this module read.
        (path) => versionSources.has(path),
      ),
    );
    if (validated) prepared = { current, desired };
  } catch (error) {
    prepared = undefined;
    // Storage errors propagate; they are not mislabeled as module failures.
    if (error instanceof StorageRead) throw error.cause;
    if (options.signal?.aborted && Object.is(error, options.signal.reason))
      throw error;
    report.resolutionErrors.push({
      module: module.id,
      message: message(error),
    });
    result = { resolutions: [], links: [] };
  }
  // C-37: a large resolution write commits in batches too.
  await stage(`resolve.${module.id}.write`, () =>
    run.batched(async () =>
      prepared
        ? store.replaceAnalysis(module.id, result, prepared)
        : store.replaceAnalysis(module.id, result),
    ),
  );
}
