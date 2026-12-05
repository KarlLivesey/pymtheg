// SPDX-License-Identifier: MIT
// One module's project resolution: its freshly read input, the validation of
// what it returned and the write of its analysis.
import { resolutionFacts } from "./analysis.js";
import type { IndexOptions, IndexReport } from "./indexer.js";
import {
  filesAt,
  message,
  needsContext,
  parsedLinks,
  read,
  StorageRead,
} from "./indexer-common.js";
import type { KeptAccess } from "./indexer-kept.js";
import {
  allRecords,
  guard,
  resolverInput,
  type KeptInputs,
} from "./kept-input.js";
import type { KeptState } from "./session.js";
import type {
  ContextFile,
  GraphFile,
  GraphStorage,
  LanguageModule,
  LinkResolution,
  ResolutionResult,
  ValidatedAnalysis,
} from "./types.js";
import { count, stage } from "./work.js";

/** What a module's resolution reads from its index run. */
export interface ResolutionRun {
  store: GraphStorage;
  options: IndexOptions;
  report: IndexReport;
  keptAccess: KeptAccess;
  contexts: readonly ContextFile[];
  dependencies: ReadonlyMap<string, readonly ContextFile[]>;
  resolutionScopes: ReadonlyMap<string, ReadonlySet<string>>;
  /** The modules that own at least one stored file, after analysis. */
  modules: ReadonlySet<string>;
  batched: <T>(action: () => Promise<T>) => Promise<T>;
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
    const output = owns
      ? await runResolve(
          module,
          store,
          ownContexts,
          options.signal,
          scope,
          run.keptAccess.kept(module),
          run.keptAccess.keptInput(module),
        )
      : [];
    count(
      `resolve.${module.id}.resolutions`,
      Array.isArray(output)
        ? output.length
        : ((output as ResolutionResult).resolutions?.length ?? 0),
    );
    result = Array.isArray(output)
      ? { resolutions: output, links: [] }
      : (output as ResolutionResult);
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
    const ids =
      scope && store.symbolReferences ? referencedSymbols(result) : undefined;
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

function referencedSymbols(result: ResolutionResult): Set<string> {
  const ids = new Set<string>();
  for (const decision of [...result.resolutions, ...result.links]) {
    if (decision.targetId) ids.add(decision.targetId);
    for (const id of decision.candidateIds ?? []) ids.add(id);
  }
  for (const link of result.links) if (link.sourceId) ids.add(link.sourceId);
  return ids;
}

/** A keepsInput module's input, frozen under the test suite (C-55). */
const frozenFor = <T>(module: LanguageModule, value: T): T =>
  module.keepsInput ? guard(value) : value;
/**
 * One module's resolve over freshly read input. The input lives only in this
 * frame, so it is released when the module returns.
 */
async function runResolve(
  module: LanguageModule,
  store: GraphStorage,
  contexts: readonly ContextFile[],
  signal?: AbortSignal,
  resolutionFiles?: ReadonlySet<string>,
  kept?: KeptState,
  keptInput?: KeptInputs,
): Promise<readonly LinkResolution[] | ResolutionResult> {
  if (!module.resolve) return [];
  // Only a store that declares independent reads is trusted not to share
  // records with itself or with the next module; any other gets a deep copy.
  const own = <T>(value: T): T =>
    store.independentReads === true ? value : structuredClone(value);
  // Each read is staged and counted, and evaluated as an argument: records
  // held in a named local of this frame outlived the module (C-2 memory test).
  const input = async <T>(what: string, load: () => Promise<T[]>) =>
    stage(`resolve.${module.id}.input`, async () => {
      const list = await load();
      count(`resolve.${module.id}.input${what}`, list.length);
      return list;
    });
  // C-55: the kept resolver input, brought up to date (scoped projection
  // and symbols); a module without one reads both afresh below.
  const scopedKinds =
    resolutionFiles && module.scopedFileLinkKinds && store.resolutionFiles
      ? module.scopedFileLinkKinds
      : undefined;
  const fromKept = keptInput
    ? await stage(`resolve.${module.id}.input`, async () => {
        const value = await resolverInput(
          keptInput,
          scopedKinds,
          {
            allPaths: async () =>
              (await read(() => store.fileSummaries!())).map(
                (file) => file.path,
              ),
            projection: async (paths) =>
              await read(() => store.resolutionFiles!(scopedKinds!, paths)),
            symbols: async (paths) =>
              await read(() => store.symbolsOfFiles!(paths)),
          },
          store.writeMark!(),
        );
        count(`resolve.${module.id}.inputSymbols`, value.symbols.length);
        if (value.projection)
          count(`resolve.${module.id}.inputFiles`, value.projection.length);
        return value;
      })
    : undefined;
  return (
    (await stage(`resolve.${module.id}.withInput`, async () =>
      module.resolve!({
        projectId: store.projectId,
        ...(signal ? { signal } : {}),
        ...(kept ? { kept } : {}),
        ...(resolutionFiles
          ? { resolutionFiles: new Set(resolutionFiles) }
          : {}),
        files:
          module.resolutionNeedsFiles === false
            ? []
            : (fromKept?.projection ??
              (keptInput && !scopedKinds
                ? await input("Files", async () =>
                    allRecords(
                      keptInput,
                      (await read(() => store.fileSummaries!())).map(
                        (file) => file.path,
                      ),
                      async (paths) => await read(() => store.filesAt!(paths)),
                      (mark) => store.pathsWrittenSince!(mark),
                    ),
                  )
                : undefined) ??
              (await input("Files", async () =>
                frozenFor(
                  module,
                  own(
                    await read(() =>
                      resolutionFiles &&
                      module.scopedFileLinkKinds &&
                      store.resolutionFiles
                        ? store.resolutionFiles(module.scopedFileLinkKinds)
                        : store.files(),
                    ),
                  ),
                ),
              ))),
        contextFiles: structuredClone(contexts),
        symbols:
          fromKept?.symbols ??
          (await input("Symbols", async () =>
            frozenFor(module, own(await read(() => store.findSymbols()))),
          )),
        // Only the parsed link records: their targets are cleared below anyway.
        // Presented unresolved: no target, candidates or library targets
        // from the previous run.
        links: (
          await input("Links", async () =>
            own(
              await read(async () =>
                resolutionFiles
                  ? await store.moduleInputLinksAt!(module.id, resolutionFiles)
                  : ((await store.moduleInputLinks?.(module.id)) ??
                    (await parsedLinks(store, module.id))),
              ),
            ),
          )
        ).map(({ libraries: _previous, ...link }) => {
          void _previous;
          return {
            ...link,
            targetId: null,
            targetStatus: null,
            candidates: [],
            resolution: "unresolved" as const,
          };
        }),
      }),
    )) ?? []
  );
}
