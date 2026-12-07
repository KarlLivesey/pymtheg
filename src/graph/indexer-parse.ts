// SPDX-License-Identifier: MIT
// The parse phase: which claimed files changed, and their parse results.
import { validateResult } from "./identity.js";
import type { IndexOptions, IndexReport } from "./indexer.js";
import { AWAITING_ANALYSIS, failure, message } from "./indexer-common.js";
import { holdParsed, type ParseStaging } from "./indexer-staging.js";
import {
  PARALLEL_PARSE_FILES,
  parseInWorkers,
  parsesInWorkers,
  type ParseOutcome,
} from "./parse-pool.js";
import type {
  ContextFile,
  GraphFile,
  GraphStorage,
  LanguageModule,
  ParseResult,
} from "./types.js";
import { count, stage } from "./work.js";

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
  canReuse: boolean;
  unfinished: boolean;
  onFileCompared: IndexOptions["onFileCompared"];
  /** Receives each changed file's parsed record. */
  staging: ParseStaging;
  signal?: AbortSignal | undefined;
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
  const { store, completed, canReuse } = input;
  const cacheableFailures = new Set<string>();
  const changed = new Set<string>();
  const previousFiles = new Map<string, GraphFile>();
  const incompatible = new Set<string>();
  // The changed files, in claim order: parsed below, then staged in this order.
  const toParse: {
    path: string;
    module: LanguageModule;
    source: ContextFile;
  }[] = [];
  for (const [path, module] of input.claims) {
    const source = input.captures.get(path)!;
    input.onFileCompared?.(path);
    const trusted = completed?.get(module.id) === module.version;
    const reuse = canReuse && module.incrementalAnalysis === true && trusted;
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
      }),
    );
    if (previous.unchanged) {
      report.unchanged++;
      continue;
    }
    if (reuse) {
      if (previous.file) previousFiles.set(path, previous.file);
      else {
        incompatible.add(module.id);
        count(`index.incompatible.${module.id}`);
      }
    }
    toParse.push({ path, module, source });
  }
  // A module whose parse reads its input alone parses many files in worker
  // threads (parse-pool.ts); the outcomes are the same, in the same order.
  const byModule = new Map<string, typeof toParse>();
  for (const item of toParse)
    if (item.source.status !== "failed" && item.module.parse)
      byModule.set(item.module.id, [
        ...(byModule.get(item.module.id) ?? []),
        item,
      ]);
  const pooled = new Map<string, ParseOutcome>();
  for (const [id, items] of byModule) {
    if (
      items.length < PARALLEL_PARSE_FILES ||
      !(await parsesInWorkers(items[0]!.module))
    )
      continue;
    count(`parse.${id}.files`, items.length);
    count(`parse.${id}.inWorkers`, items.length);
    const module = items[0]!.module;
    const outcomes = await stage(`parse.${id}`, () =>
      parseInWorkers(
        id,
        items.map(({ path, source }) => ({ path, text: source.text })),
        input.signal,
        (index) => module.wraps?.parsed(items[index]!.path),
      ),
    );
    items.forEach((item, i) => pooled.set(item.path, outcomes[i]!));
  }
  for (const { path, module, source } of toParse) {
    let result: ParseResult;
    if (source.status === "failed")
      result = failure(source.diagnostics[0]!.message);
    else if (!module.parse) result = failure(AWAITING_ANALYSIS);
    else {
      try {
        const outcome = pooled.get(path);
        if (outcome && "error" in outcome) throw Error(outcome.error);
        if (!outcome) count(`parse.${module.id}.files`);
        result = outcome
          ? outcome.result
          : await stage(`parse.${module.id}`, () =>
              module.parse!({ path, text: source.text }),
            );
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
  return { cacheableFailures, changed, previousFiles, incompatible };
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
  },
): Promise<{ unchanged: boolean; file?: GraphFile }> {
  if (
    !options.unfinished &&
    !options.rebuild &&
    source.status === "clean" &&
    summary?.module === module.id &&
    summary.version === module.version &&
    summary.hash === source.hash &&
    summary.status !== "failed"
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
    JSON.stringify(old.result) === JSON.stringify(failure(options.undecodable))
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
    }
  }
  return {
    unchanged: false,
    ...(compatible && options.reuse ? { file: old } : {}),
  };
}
