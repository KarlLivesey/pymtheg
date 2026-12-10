// SPDX-License-Identifier: MIT
// One module's resolver input, read afresh from the store for that module:
// its own files and symbols, and the other modules' files as paths only.
import { isDeepStrictEqual } from "node:util";
import { compare } from "./identity.js";
import { filesAt, parsedLinks, read, summaries } from "./indexer-common.js";
import {
  allRecords,
  guard,
  resolverInput,
  storeOrder,
  type KeptInputs,
} from "./kept-input.js";
import type { KeptState } from "./session.js";
import type {
  ContextFile,
  GraphLink,
  GraphStorage,
  GraphSymbol,
  LanguageModule,
  LinkResolution,
  ParseStatus,
  ResolutionFile,
  ResolutionContext,
  ResolutionInput,
  ResolutionResult,
} from "./types.js";
import { count, stage } from "./work.js";

/** A keepsInput module's input, frozen under the test suite (C-55). */
const frozenFor = <T>(module: LanguageModule, value: T): T =>
  module.keepsInput ? guard(value) : value;

/**
 * Another module's file as a resolver sees it: its path, module and status,
 * with none of its facts (no diagnostics, symbols or links). A resolver
 * decides only its own module's links, from its own module's facts.
 */
function otherFile(file: {
  path: string;
  module: string;
  status: ParseStatus;
}): ResolutionFile {
  const result = {
    status: file.status,
    diagnostics: [],
    symbols: [],
    links: [],
  };
  return { path: file.path, module: file.module, result };
}

/** The module's records with the other modules' files, in `order`. */
const withOthers = <T extends ResolutionFile>(
  records: readonly T[],
  others: readonly ResolutionFile[],
  order: (a: string, b: string) => number,
): ResolutionFile[] =>
  [...records, ...others].sort((a, b) => order(a.path, b.path));

/** The symbols of these files, in `findSymbols()` order (by id). */
async function symbolsOf(
  store: GraphStorage,
  module: string,
  paths: readonly string[],
): Promise<GraphSymbol[]> {
  if (!store.symbolsOfFiles)
    return (await store.findSymbols()).filter(
      (symbol) => symbol.module === module,
    );
  return [...(await store.symbolsOfFiles(paths)).values()]
    .flat()
    .sort((a, b) => compare(a.id, b.id));
}

/** Files read into one page of a paged resolution input. */
const RESOLUTION_PAGE = 256;

/**
 * Parsed links as a resolver is handed them: unresolved, with no target,
 * candidates or library targets from the previous run.
 */
const unresolvedLinks = (links: readonly GraphLink[]): GraphLink[] =>
  links.map(({ libraries: _previous, ...link }) => {
    void _previous;
    return {
      ...link,
      targetId: null,
      targetStatus: null,
      candidates: [],
      resolution: "unresolved" as const,
    };
  });

/**
 * A module's own files, symbols and parsed links, read a group of files at
 * a time. Records are read without their text, symbols or links where the
 * store can (`resolutionFiles` with no link kinds).
 */
function pagedInput(
  store: GraphStorage,
  module: LanguageModule,
  paths: readonly string[],
): ResolutionInput {
  return {
    pages: async function* () {
      for (let start = 0; start < paths.length; start += RESOLUTION_PAGE) {
        const page = paths.slice(start, start + RESOLUTION_PAGE);
        const files = await read(async () =>
          store.resolutionFiles
            ? await store.resolutionFiles([], page)
            : (await filesAt(store, page)).map(({ path, module, result }) => ({
                path,
                module,
                result: {
                  status: result.status,
                  diagnostics: result.diagnostics,
                  links: [],
                  ...(result.data === undefined ? {} : { data: result.data }),
                },
              })),
        );
        const symbols = await read(() => symbolsOf(store, module.id, page));
        const links = unresolvedLinks(
          await read(async () =>
            store.moduleInputLinksAt
              ? await store.moduleInputLinksAt(module.id, new Set(page))
              : (await parsedLinks(store, module.id)).filter((link) =>
                  page.includes(link.file),
                ),
          ),
        );
        count(`resolve.${module.id}.inputFiles`, files.length);
        count(`resolve.${module.id}.inputSymbols`, symbols.length);
        count(`resolve.${module.id}.inputLinks`, links.length);
        // As for whole input: a store that does not declare independent
        // reads hands the module a copy.
        yield store.independentReads === true
          ? { files, symbols, links }
          : structuredClone({ files, symbols, links });
      }
    },
  };
}

/**
 * One module's resolve over freshly read input. The input lives only in this
 * frame, so it is released when the module returns. Only the module's own
 * files and symbols are decoded: every module decides links from its own
 * module's facts, and reads other files for their paths at most.
 */
export async function runResolve(
  module: LanguageModule,
  store: GraphStorage,
  contexts: readonly ContextFile[],
  signal?: AbortSignal,
  resolutionFiles?: ReadonlySet<string>,
  kept?: KeptState,
  keptInput?: KeptInputs,
  /** Where an emitting module's decisions go (`emitsResolutions`). */
  emitDecisions?: ResolutionContext["emitDecisions"],
  root?: string,
  /** The module's values for this run (`runState`). */
  runState?: Map<string, unknown>,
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
  const listing = await read(() => summaries(store));
  const ownPaths = listing
    .filter((file) => file.module === module.id)
    .map((file) => file.path);
  // A module that reads its unscoped input by page is handed no records.
  if (module.readsResolutionInput && !resolutionFiles)
    return (
      (await stage(`resolve.${module.id}.withInput`, async () =>
        module.resolve!({
          projectId: store.projectId,
          ...(root ? { root } : {}),
          ...(signal ? { signal } : {}),
          ...(kept ? { kept } : {}),
          ...(runState ? { runState } : {}),
          files: [],
          contextFiles: structuredClone(contexts),
          symbols: [],
          links: [],
          input: pagedInput(store, module, ownPaths),
          ...(module.emitsResolutions && emitDecisions
            ? { emitDecisions }
            : {}),
        }),
      )) ?? []
    );
  const others = listing
    .filter((file) => file.module !== module.id)
    .map(otherFile);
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
            allPaths: () => Promise.resolve(ownPaths),
            projection: async (paths) =>
              await read(() => store.resolutionFiles!(scopedKinds!, paths)),
            symbols: async (paths) =>
              await read(() => store.symbolsOfFiles!(paths)),
          },
          store.writeMark!(),
        );
        count(`resolve.${module.id}.inputSymbols`, value.symbols.length);
        if (value.projection)
          count(
            `resolve.${module.id}.inputFiles`,
            value.projection.length + others.length,
          );
        return value;
      })
    : undefined;
  // The parsed links, then the symbols: of only the files the module names
  // for those links (`resolutionSymbolFiles`), else of every file. Read in
  // a frame of their own, which ends before the module runs.
  const linksAndSymbols = async () => {
    // Only the parsed link records, presented unresolved: no target,
    // candidates or library targets from the previous run.
    const links = unresolvedLinks(
      await input("Links", async () =>
        own(
          await read(async () =>
            resolutionFiles
              ? await store.moduleInputLinksAt!(module.id, resolutionFiles)
              : ((await store.moduleInputLinks?.(module.id)) ??
                (await parsedLinks(store, module.id))),
          ),
        ),
      ),
    );
    if (fromKept) return { links, symbols: fromKept.symbols };
    const named = module.resolutionSymbolFiles
      ? new Set(module.resolutionSymbolFiles(links))
      : undefined;
    const symbols = await input("Symbols", async () =>
      frozenFor(
        module,
        own(
          await read(async () =>
            named
              ? (
                  await symbolsOf(
                    store,
                    module.id,
                    ownPaths.filter((path) => named.has(path)),
                  )
                ).filter((symbol) => named.has(symbol.file))
              : await symbolsOf(store, module.id, ownPaths),
          ),
        ),
      ),
    );
    return { links, symbols };
  };
  // Under the test suite, a module that names its symbol files decides
  // the same with every symbol of its files: it read no other symbol.
  const resolveWith = async (context: ResolutionContext) => {
    const result = await module.resolve!(context);
    if (
      process.env.PYMTHEG_TEST !== "1" ||
      !module.resolutionSymbolFiles ||
      module.emitsResolutions ||
      fromKept
    )
      return result;
    const every = await module.resolve!({
      ...context,
      symbols: await read(() => symbolsOf(store, module.id, ownPaths)),
    });
    if (!isDeepStrictEqual(every, result))
      throw Error(
        `The ${module.id} resolver read a symbol outside resolutionSymbolFiles`,
      );
    return result;
  };
  return (
    (await stage(`resolve.${module.id}.withInput`, async () =>
      resolveWith({
        projectId: store.projectId,
        ...(root ? { root } : {}),
        ...(signal ? { signal } : {}),
        ...(kept ? { kept } : {}),
        ...(runState ? { runState } : {}),
        ...(resolutionFiles
          ? { resolutionFiles: new Set(resolutionFiles) }
          : {}),
        files:
          module.resolutionNeedsFiles === false
            ? []
            : fromKept?.projection
              ? frozenFor(
                  module,
                  withOthers(fromKept.projection, others, storeOrder),
                )
              : keptInput && !scopedKinds
                ? await input("Files", async () =>
                    frozenFor(
                      module,
                      withOthers(
                        await allRecords(
                          keptInput,
                          ownPaths,
                          async (paths) =>
                            await read(() => store.filesAt!(paths)),
                          (mark) => store.pathsWrittenSince!(mark),
                        ),
                        others,
                        compare,
                      ),
                    ),
                  )
                : await input("Files", async () =>
                    frozenFor(
                      module,
                      own(
                        scopedKinds
                          ? withOthers(
                              await read(() =>
                                store.resolutionFiles!(scopedKinds, ownPaths),
                              ),
                              others,
                              storeOrder,
                            )
                          : withOthers(
                              await read(() => filesAt(store, ownPaths)),
                              others,
                              compare,
                            ),
                      ),
                    ),
                  ),
        contextFiles: structuredClone(contexts),
        ...(await linksAndSymbols()),
      }),
    )) ?? []
  );
}
