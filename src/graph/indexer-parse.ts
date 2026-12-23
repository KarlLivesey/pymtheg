// SPDX-License-Identifier: MIT
// The parse phase: which claimed files changed, and their parse results.
import { resultText, validateResult } from "./identity.js";
import type { IndexOptions, IndexReport } from "./indexer.js";
import { AWAITING_ANALYSIS, failure, message } from "./indexer-common.js";
import { holdParsed, type ParseStaging } from "./indexer-staging.js";
import type {
  ContextFile,
  GraphFile,
  GraphStorage,
  LanguageModule,
  ParseOutcome,
  ParseResult,
} from "./types.js";
import { count, stage } from "./work.js";

/** A module's changed files are parsed together (`parseMany`) from this many. */
const PARSE_MANY_FILES = 64;

/** A stored file's summary, as the run read it before any write. */
type StoredSummary = {
  module: string;
  version?: string;
  hash?: string;
  status: GraphFile["result"]["status"];
};

export interface ParseInput {
  store: GraphStorage;
  claims: ReadonlyMap<string, LanguageModule>;
  captures: ReadonlyMap<string, ContextFile>;
  undecodable: ReadonlyMap<string, string>;
  oldFileByPath: ReadonlyMap<string, StoredSummary>;
  /** The analysis completion: each trusted module's version. */
  completed: ReadonlyMap<string, string> | undefined;
  /** Whether a module may reuse its earlier analysis. */
  reuses: (module: LanguageModule) => boolean;
  unfinished: boolean;
  /** False for a sync: a stored failure that is retried stays while its
   * file is unchanged; the next explicit index retries it (#926). */
  retryFailures: boolean;
  onFileCompared: IndexOptions["onFileCompared"];
  /** Receives each changed file's parsed record. */
  staging: ParseStaging;
}

export interface ParseOutput {
  cacheableFailures: Set<string>;
  changed: Set<string>;
  /** The previous records of reusing modules' changed files (C-27). */
  previousFiles: Map<string, GraphFile>;
  /** Modules with a changed file that has no compatible previous record. */
  incompatible: Set<string>;
}

/** Compares each claimed file with storage and parses those that changed. */
export async function parseChanged(
  input: ParseInput,
  report: IndexReport,
): Promise<ParseOutput> {
  const { store, completed } = input;
  const cacheableFailures = new Set<string>();
  const changed = new Set<string>();
  const previousFiles = new Map<string, GraphFile>();
  const incompatible = new Set<string>();
  // Every claimed file is compared with storage first, in claim order; the
  // changed ones are then parsed and held in that same order.
  const jobs: {
    path: string;
    module: LanguageModule;
    source: ContextFile;
    /** Decided without parsing (an unreadable file, no parse phase). */
    result?: ParseResult;
  }[] = [];
  for (const [path, module] of input.claims) {
    const source = input.captures.get(path)!;
    input.onFileCompared?.(path);
    const trusted = completed?.get(module.id) === module.version;
    const reuse = input.reuses(module);
    // A direct store write can remove parsed links even while the source hash
    // still matches. Rebuild parse facts as well when the completion is gone.
    const rebuild =
      !!completed && module.incrementalAnalysis === true && !trusted;
    const previous = await stage("index.previous", () =>
      previousParse(store, source, module, input.oldFileByPath.get(path), {
        unfinished: input.unfinished,
        rebuild,
        reuse,
        undecodable: input.undecodable.get(path),
        retryFailures: input.retryFailures,
      }),
    );
    if (previous.unchanged) {
      report.unchanged++;
      continue;
    }
    if (reuse) {
      if (previous.file) previousFiles.set(path, previous.file);
      else if (input.oldFileByPath.has(path) || !module.scopesFileChanges) {
        incompatible.add(module.id);
        count(`index.incompatible.${module.id}`);
      }
    }
    jobs.push({
      path,
      module,
      source,
      ...(source.status === "failed"
        ? { result: failure(source.diagnostics[0]!.message) }
        : !module.parse
          ? { result: failure(AWAITING_ANALYSIS) }
          : {}),
    });
  }
  // A module's many changed files are parsed together where it offers that.
  const batches = new Map<LanguageModule, AsyncIterator<ParseOutcome>>();
  for (const module of new Set(jobs.map((job) => job.module))) {
    const sources = jobs
      .filter((job) => job.module === module && !job.result)
      .map(({ path, source }) => ({ path, text: source.text }));
    const batch =
      sources.length >= PARSE_MANY_FILES && module.parseMany?.(sources);
    if (batch) batches.set(module, batch[Symbol.asyncIterator]());
  }
  try {
    for (const { path, module, source, result: decided } of jobs) {
      let result: ParseResult;
      if (decided) result = decided;
      else {
        try {
          count(`parse.${module.id}.files`);
          const batch = batches.get(module);
          result = await stage(`parse.${module.id}`, async () => {
            if (!batch) return module.parse!({ path, text: source.text });
            const next = await batch.next();
            if (next.done)
              throw Error(`${module.id} parsed fewer files than it was given`);
            if ("error" in next.value) throw Error(next.value.error);
            return next.value.result;
          });
          validateResult(source.text, result);
          if (result.status === "failed" && result.failureKind !== "transient")
            cacheableFailures.add(path);
        } catch (error) {
          const detail = message(error);
          report.errors.push({ path, message: detail });
          result = failure(detail);
        }
      }
      holdParsed(input.staging, {
        path,
        text: source.text,
        hash: source.hash,
        module: module.id,
        version: module.version,
        result,
      });
      changed.add(path);
    }
  } finally {
    for (const batch of batches.values()) await batch.return?.();
  }
  return { cacheableFailures, changed, previousFiles, incompatible };
}

/**
 * Whether a claimed file whose bytes hash to `hash` keeps its stored record
 * from that record's summary alone: the same module version stored it from
 * the same bytes, and the run neither writes every record again (an
 * unfinished run) nor rebuilds the module's facts. A stored failure is kept
 * so only by a run that retries no failure (a sync): such a run keeps a
 * certified failure and a retried one alike while the file is unchanged
 * (`previousParse`), so the stored record decides nothing more.
 */
export function keptBySummary(
  summary: StoredSummary | undefined,
  module: LanguageModule,
  hash: string,
  options: { unfinished: boolean; rebuild: boolean; retryFailures: boolean },
): boolean {
  return (
    !options.unfinished &&
    !options.rebuild &&
    summary?.module === module.id &&
    summary.version === module.version &&
    summary.hash === hash &&
    (summary.status !== "failed" || !options.retryFailures)
  );
}

/** Keep decoded old facts only for edits that might use scoped analysis. */
async function previousParse(
  store: GraphStorage,
  source: ContextFile,
  module: LanguageModule,
  summary: StoredSummary | undefined,
  options: {
    unfinished: boolean;
    rebuild: boolean;
    reuse: boolean;
    /** The decoding failure this run gave the captured bytes, if any (C-85). */
    undecodable: string | undefined;
    retryFailures: boolean;
  },
): Promise<{ unchanged: boolean; file?: GraphFile }> {
  if (
    source.status === "clean" &&
    keptBySummary(summary, module, source.hash, options)
  )
    return { unchanged: true };
  const old = await store.getFile(source.path);
  const compatible =
    old?.module === module.id && old.version === module.version;
  // Every record of an unfinished run is written again, including records
  // whose hashes already match the captured files.
  // C-85: the same complete bytes that again fail to decode, stored by this
  // module version as exactly the failure this run would write (no text, no
  // facts), are unchanged, as a certified parse failure is. The file is still
  // read and hashed on every run and its failure is still reported. A read
  // error is never certified: it has no bytes and no hash.
  if (
    !options.unfinished &&
    compatible &&
    options.undecodable !== undefined &&
    source.status === "failed" &&
    source.hash !== "" &&
    old.hash === source.hash &&
    old.text === "" &&
    resultText(old.result) === resultText(failure(options.undecodable))
  ) {
    if (
      !options.rebuild ||
      ((await store.findSymbols({ file: source.path })).length === 0 &&
        (await store.analysisLinksAt?.(module.id, new Set([source.path])))
          ?.length === 0)
    )
      return { unchanged: true };
  }
  if (
    !options.unfinished &&
    compatible &&
    source.status === "clean" &&
    old.hash === source.hash
  ) {
    if (old.result.status !== "failed") {
      if (!options.rebuild) return { unchanged: true };
    } else if (await store.isParseFailure?.(source.path)) {
      // A certified content failure can remain cached if it has no facts
      // to restore and its stored graph is still empty.
      if (
        !options.rebuild ||
        (old.result.symbols.length === 0 &&
          old.result.links.length === 0 &&
          (await store.findSymbols({ file: source.path })).length === 0 &&
          (await store.analysisLinksAt?.(module.id, new Set([source.path])))
            ?.length === 0)
      )
        return { unchanged: true };
    } else if (!options.retryFailures && !options.rebuild)
      // A sync keeps a failure that is retried (an internal error, a
      // compiler limit) while its file, module and version are unchanged:
      // the next explicit index retries it (#926).
      return { unchanged: true };
  }
  return {
    unchanged: false,
    ...(compatible && options.reuse ? { file: old } : {}),
  };
}
