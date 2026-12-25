// SPDX-License-Identifier: MIT
// The graph command's answer, read in one store snapshot: counts, failed
// files, the toolchain state, warnings and the query's result.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { storagePath, writeAheadLogRefused } from "../storage/local.js";
import { tryLock } from "../storage/process-lock.js";
import { queryBoundWarning } from "./query-bound.js";
import { readMetadata, type CommandMetadata } from "./command-checkpoint.js";
import type { VerifiedCompletion } from "./commands-freshness.js";
import { queryGraph } from "./command-queries.js";
import type {
  CapturedPath,
  InventoryListing,
  StaleFile,
} from "./command-snapshot.js";
import { rustGaps, type ToolchainState } from "./command-toolchain.js";
import { HOLDS_VALUE } from "./languages/rust/toolchain-script-messages.js";
import type { GraphRequest, GraphResponse } from "./commands.js";
import type { CommandSettings } from "./commands-settings.js";
import type { IndexReport } from "./indexer.js";
import { AWAITING_ANALYSIS } from "./indexer-common.js";
import { leavesOut, leftOutLine } from "./left-out.js";
import type { LanguageRegistry } from "./registry.js";
import * as graphStore from "./store.js";
import type { SqliteGraphStore } from "./store.js";
import {
  memoryLeftFree,
  nestedRunView,
  secondRunEnded,
  secondRunView,
  type FurtherRun,
} from "./rust-second-run.js";
import { usableMemory } from "./usable-memory.js";
import { textPage } from "../shared/text-pages.js";
import { trustAnswerHow } from "../project/trust.js";
import { stageSync } from "./work.js";
import { keptCheckpoint } from "./query-floor.js";

export interface ResponseInput {
  request: GraphRequest;
  signal: AbortSignal;
  root: string;
  registry: LanguageRegistry;
  store: SqliteGraphStore | null;
  exists: boolean;
  shouldIndex: boolean;
  /** The completion an explicit index verified, if it needed no run. */
  verified: VerifiedCompletion | null;
  listing: InventoryListing;
  inventory: CapturedPath[];
  stale: StaleFile[];
  depth: number;
  limit: number;
  report: IndexReport | null;
  durationMs: number | null;
  reportedToolchain: ToolchainState | undefined;
  invalidatedRustKey: string | undefined;
  settings: CommandSettings;
  rustSettingsCurrent: () => boolean;
  fingerprintOf: (
    projectId: string | undefined,
    inventory: CapturedPath[],
    metadata: CommandMetadata,
  ) => string;
}

/** What an answer says of itself until the first index has finished. */
function notCheckedYet(
  command: GraphRequest["command"],
  /** Files it has not read as they are now. */
  toCome: number,
): string {
  const unfinished = "Not checked yet: the first index has not finished.";
  if (["path", "implementations", "uses"].includes(command))
    return `${unfinished} This answer needs it: ask again when it has.`;
  const missing = toCome
    ? ` but for ${toCome} ${toCome === 1 ? "file" : "files"} not read yet or changed since: a name that is not found may be there`
    : "";
  return `${unfinished} Names and source are complete${missing}; callers are matched by name.`;
}

/** The command's response from the store as it is now. */
export function commandResponse(input: ResponseInput): GraphResponse {
  const { request, registry, store, inventory, stale, settings } = input;
  const { toolchains } = settings;
  const toolchainOn = Object.keys(toolchains).length > 0;
  const verifiedNoEdit = input.verified !== null;
  let { report, durationMs } = input;
  const finalState =
    input.verified?.checkpoint ??
    stageSync("command.checkpointRead", () => keptCheckpoint(store));
  const metadata = finalState ?? readMetadata(store);
  // A tree with nothing to index needs no index: with no store either, the
  // answer is that of a complete, empty one.
  const emptyTree = !store && inventory.length === 0;
  const trusted =
    emptyTree ||
    (finalState?.fingerprint ===
      input.fingerprintOf(store?.projectId, inventory, metadata) &&
      input.rustSettingsCurrent());
  const files = metadata.files;
  if (verifiedNoEdit && trusted) {
    report = reusedReport(input.listing, metadata, inventory, registry);
    durationMs = 0;
  }
  const failed = failedFiles(metadata, inventory, report);
  const response: GraphResponse = {
    schema: "pymtheg.graph/v1",
    command: request.command,
    root: input.root,
    indexExists: input.exists,
    status: "ok",
    exitCode: 0,
    sync: {
      mode:
        request.command === "index"
          ? "index"
          : request.command === "status"
            ? "status"
            : request.noSync
              ? "disabled"
              : input.shouldIndex
                ? "updated"
                : "unchanged",
      durationMs,
      revision:
        input.verified?.revision ??
        (store ? graphStore.indexRevision(store) : null),
      report,
      complete: trusted,
    },
    modules: moduleSummaries(registry, files),
    // The completion record is kept for later reads (keptCheckpoint): the
    // answer copies what it takes from it, so no caller can change it.
    counts: { ...metadata.counts },
    failedFiles: [...failed.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
    staleFiles: stale,
    warnings: [],
    truncated: false,
    limit: input.limit,
    resultCounts: {
      matches: 0,
      symbols: 0,
      links: 0,
      callers: 0,
      observedLinks: 0,
    },
    data: null,
  };
  if (settings.trust) {
    response.trust = settings.trust;
    if (settings.trust === "unanswered") response.trustAnswer = trustAnswerHow;
  }
  const finalToolchain = finalState?.toolchain;
  const lastRust = finalState
    ? finalToolchain?.rust?.state
    : store
      ? graphStore.lastRustToolchainState(store)
      : undefined;
  // A no-sync query cannot rebuild known stale rows. An interrupted or
  // overtaken run can also leave rows with no matching completion.
  const withholdRust =
    (input.invalidatedRustKey !== undefined &&
      finalToolchain?.rust?.key === input.invalidatedRustKey) ||
    (finalToolchain?.rust?.state === "used" &&
      !finalToolchain.rust.rustProbe) ||
    ((!trusted || toolchains.rust === undefined) &&
      (lastRust === "used" ||
        (!finalState && input.reportedToolchain?.rust?.state === "used") ||
        (!finalState &&
          files.some((file) => file.module === "rust") &&
          !!store &&
          graphStore.hasRustToolchainLinks(store))));
  if (toolchainOn) {
    const state = finalToolchain ?? input.reportedToolchain;
    const rust = state?.rust;
    response.toolchain = {
      setting: toolchains,
      ...(toolchains.go === undefined
        ? {}
        : {
            go:
              verifiedNoEdit && state?.go?.state === "used"
                ? { ...structuredClone(state.go), cached: true }
                : state?.go
                  ? structuredClone(state.go)
                  : { state: "not-indexed" },
          }),
      ...(toolchains.rust === undefined
        ? {}
        : {
            rust:
              verifiedNoEdit && rust?.state === "used"
                ? { ...structuredClone(rust), cached: true }
                : rust
                  ? structuredClone(rust)
                  : { state: "not-indexed" },
          }),
    };
  }
  if (withholdRust) {
    response.sync.complete = false;
    if (response.toolchain && toolchains.rust !== undefined)
      response.toolchain = {
        ...response.toolchain,
        rust: {
          state: "stale",
          reason: "the Rust toolchain rows have no current completion",
        },
      };
    response.warnings.push({
      code: "rust-toolchain-rows-stale",
      incomplete: true,
      message:
        "Stored Rust toolchain links are stale. Sync the graph to get current source-only answers.",
      files: [],
    });
  }
  pushUnfinishedScripts(response);
  const background =
    request.command === "status" &&
    // Not the run that asks this itself.
    !request.rustSecondRun &&
    toolchains.rust !== undefined &&
    backgroundIndexRuns(input.root);
  const rust = response.toolchain?.rust;
  if (rust && (request.command === "index" || request.command === "status")) {
    const gap = rustGaps(rust);
    if (gap) rust.gapNote = gap;
    const asked = {
      setting: settings.rustAllFeatures,
      running: background,
      usableBytes: usableMemory,
      leftFree: memoryLeftFree(),
    };
    const ended = (run: FurtherRun) =>
      secondRunEnded(input.root, run, rust.key);
    const view = secondRunView(rust, { ...asked, ended: ended("features") });
    if (view) {
      rust.secondRunNote = view.note;
      rust.secondRunReady = view.ready;
    }
    const nested = nestedRunView(rust, {
      ...asked,
      // The one with every feature on comes first.
      running: background && !view?.ready,
      ended: ended("nested"),
    });
    if (nested) {
      rust.nestedNote = nested.note;
      rust.nestedReady = nested.ready;
    }
  }
  // With code behind features waiting and all else stored, it is at that.
  if (background && !rust?.secondRunNote && !rust?.nested?.waiting.length)
    response.warnings.push({
      code: "rust-index-running",
      message:
        "A background index is working out Rust's toolchain-backed links; until it is done, answers are those of the last one.",
      files: [],
    });
  // status and --no-sync never run the toolchain: whatever its inputs did
  // since the last sync (Go version, go.sum, a local replace target, Go
  // files the index does not capture) is not seen. Say so.
  if (toolchainOn && (request.command === "status" || request.noSync))
    response.warnings.push({
      code: "toolchain-inputs-not-rechecked",
      message:
        "Toolchain-backed facts are as recorded at the last sync; external toolchain inputs were not re-checked. Sync (a query without --no-sync, or graph index) to re-check them.",
      files: [],
    });
  pushSettingsWarnings(response, settings);
  if (failed.size)
    response.warnings.push({
      code: "failed-files",
      incomplete: true,
      message:
        "Failed files can hide declarations or affect resolution. Answers are incomplete; inspect every named file.",
      files: response.failedFiles.map((f) => f.path),
    });
  const partial = files.filter((file) => file.status === "partial");
  // Until the first index has finished, one line says what is there.
  const early = !!store && files.length > 0 && graphStore.atSyntaxLevel(store);
  const readInPart = partial.filter(
    (file) => !early || file.diagnostic?.message !== AWAITING_ANALYSIS,
  );
  if (readInPart.length) {
    const file =
      request.command === "index" || request.command === "status"
        ? readInPart.find((item) => item.diagnostic?.message)
        : undefined;
    const example = file?.diagnostic
      ? {
          path: preview(file.path, 100),
          reason: preview(file.diagnostic.message, 240),
        }
      : undefined;
    let message = "Partial files may have missing declarations.";
    if (example)
      message += ` For ${JSON.stringify(example.path)} the index reported ${JSON.stringify(example.reason)}`;
    response.warnings.push({
      code: "partial-files",
      incomplete: true,
      message,
      ...(example && { example }),
      files: readInPart.map((file) => file.path),
    });
  }
  // One that the first index has not come to is not stale.
  const outdated = stale.filter(({ change }) => !early || change !== "added");
  if (outdated.length)
    response.warnings.push({
      code: "stale-files",
      incomplete: true,
      message:
        "Captured facts differ from current content or module versions; answers may be affected. Line/column values use the stored snapshot and may not match the current file.",
      files: outdated.map((f) => f.path),
    });
  if (report?.analysisErrors.length || report?.resolutionErrors.length)
    response.warnings.push({
      code: "module-errors",
      incomplete: true,
      message:
        "Some module phases failed; inspect sync.report. Unresolved links are not proof of absence.",
      files: [],
    });
  if (report?.writesWithoutLog)
    response.warnings.push({
      code: "store-without-write-ahead-log",
      message: `${report.writesWithoutLog} writes committed one at a time: ${writeAheadLogRefused(dirname(storagePath(input.root, "graph"))) ?? "another program was reading the graph store when they began"}. Slower; the answers are the same.`,
      files: [],
    });
  for (const { code, message, files, incomplete } of report?.notices ?? [])
    response.warnings.push({
      code,
      message,
      files,
      ...(incomplete ? { incomplete } : {}),
    });
  // No index has completed: the answer reads the files stored so far.
  const noneCompleted =
    !["index", "status", "sync"].includes(request.command) &&
    !emptyTree &&
    (!store || !finalState);
  if (noneCompleted) {
    const staleNow = new Set(stale.map((file) => file.path));
    const indexedFiles = store
      ? inventory.filter((file) => !staleNow.has(file.path)).length
      : 0;
    response.partial = { indexedFiles, totalFiles: inventory.length };
    if (!early)
      response.warnings.push({
        code: "index-partial",
        incomplete: true,
        message: `Partial: ${indexedFiles} of ${inventory.length} files indexed, and no index has completed yet. A symbol, caller or link missing from this answer may be in files not yet indexed or not yet resolved; it is not absent.`,
        files: [],
      });
  }
  if (early) {
    response.syntaxOnly = true;
    response.warnings.push({
      code: "syntax-only",
      incomplete: true,
      message: notCheckedYet(
        request.command,
        new Set(stale.map((file) => file.path)).size,
      ),
      files: [],
    });
  }
  if (store && !trusted && !early)
    response.warnings.push({
      code: "index-incomplete",
      incomplete: true,
      message:
        "No matching completed command index is recorded for current inputs; sync is required before trusting stored answers.",
      files: [],
    });
  if (!store && !emptyTree)
    response.warnings.push({
      code: "index-missing",
      incomplete: true,
      message: "No graph index exists. Run graph index or enable sync.",
      files: [],
    });
  if (request.command === "status")
    response.data = {
      retryableFiles: files
        .filter((f) => f.status === "failed" && !f.cacheable)
        .map((f) => f.path),
    };
  else if (
    request.command !== "index" &&
    request.command !== "sync" &&
    (store || emptyTree) &&
    // What is declared rests on no link: only answers with links wait.
    (!withholdRust || ["search", "symbol"].includes(request.command))
  ) {
    const command = request.command;
    // An empty tree's query runs on an empty index, so it answers as one.
    const queried = store ?? graphStore.openSqliteGraphStore(":memory:");
    // C-48 review: every store read of a query is a checkpoint, so a cancel
    // during query evaluation is acted on at the next read.
    let query;
    try {
      query = graphStore.withReadCheckpoint(
        queried,
        () => input.signal.throwIfAborted(),
        () =>
          queryGraph(
            queried,
            command,
            request.args ?? [],
            input.depth,
            input.limit,
            request.caseSensitive ?? false,
            request.includePossible ?? false,
            request.eachInput ?? false,
          ),
      );
    } finally {
      if (!store) graphStore.close(queried);
    }
    response.data = query.data;
    response.truncated = query.truncated;
    response.status = query.status;
  }
  if (
    [
      "callers",
      "impact",
      "path",
      "uses",
      "explore",
      "references",
      "implementations",
    ].includes(request.command) &&
    response.counts.unresolved > 0 &&
    !early
  )
    response.warnings.push({
      code: "unresolved-coverage",
      incomplete: true,
      message:
        "Unresolved links may hide additional callers or paths; returned routes are observations, not a completeness proof.",
      files: [],
    });
  // Read in part on purpose. A caller may be in what is left out of any such
  // file; other answers say it of the files they are about.
  type Item = { symbol?: { file: string; module: string } };
  const asked = (response.data ?? {}) as Item & {
    path?: string;
    from?: Item["symbol"];
    to?: Item["symbol"];
    explore?: { symbols: Item[] };
  };
  const symbols = [asked.symbol, asked.from, asked.to].concat(
    asked.explore?.symbols.map(({ symbol }) => symbol) ?? [],
  );
  const about = new Set([asked.path, ...symbols.map((symbol) => symbol?.file)]);
  const ofAll =
    ["index", "status"].includes(request.command) ||
    (["callers", "references", "impact", "path", "explore"].includes(
      request.command,
    ) &&
      symbols.some((symbol) => symbol && leavesOut(symbol.module)));
  const inPart = files.filter(
    (file) => file.leftOut && (ofAll || about.has(file.path)),
  );
  if (inPart.length)
    response.warnings.push({
      code: "minified-files",
      message: leftOutLine({
        files: inPart.length,
        remark: inPart[0]!.leftOut!,
      }),
      files: inPart.map((file) => file.path),
    });
  if (response.truncated) response.warnings.push({ ...queryBoundWarning });
  response.resultCounts = resultCounts(response.data);
  const executionFailure =
    failed.size > 0 ||
    partial.length > 0 ||
    !!report?.errors.length ||
    !!report?.analysisErrors.length ||
    !!report?.resolutionErrors.length ||
    (withholdRust && request.command !== "status") ||
    (request.command === "index" && !trusted) ||
    (request.command !== "status" && !emptyTree && (!store || !finalState));
  if (executionFailure) {
    // Nothing found in a partial index is not proof of absence.
    if (
      response.status === "ok" ||
      (noneCompleted && response.status === "not-found")
    )
      response.status = "incomplete";
    response.exitCode = 2;
  }
  return response;
}

/** Count and collect versions together, without a file list per module. */
function moduleSummaries(
  registry: LanguageRegistry,
  files: CommandMetadata["files"],
): GraphResponse["modules"] {
  const byModule = new Map(
    registry.modules.map(({ id }) => [
      id,
      { count: 0, versions: new Set<string>() },
    ]),
  );
  for (const file of files) {
    const summary = byModule.get(file.module);
    // A stale index can include a module no longer in the registry.
    if (!summary) continue;
    summary.count++;
    summary.versions.add(file.version);
  }
  return registry.modules.map(({ id, version }) => {
    const { count, versions } = byModule.get(id)!;
    return { id, version, indexedVersions: [...versions].sort(), files: count };
  });
}

/** The report of an explicit index that verified the stored graph unchanged. */
function reusedReport(
  listing: InventoryListing,
  metadata: CommandMetadata,
  inventory: readonly CapturedPath[],
  registry: LanguageRegistry,
): IndexReport {
  const files = metadata.files;
  const { symbols, links, unresolved, library } = metadata.counts;
  const failed = files
    .filter((file) => file.status === "failed")
    .map((file) => file.path);
  const partial = files
    .filter((file) => file.status === "partial")
    .map((file) => file.path);
  const reportedPaths = registry.modules
    .filter(
      (module) =>
        module.reportsAnalysisPath &&
        files.some((file) => file.module === module.id),
    )
    .map((module) => ({ module: module.id, path: "reused" as const }));
  return {
    ...listing,
    unclaimed: listing.unclaimed.sort(),
    ignoredSymlinks: listing.ignoredSymlinks.sort(),
    claimed: files.length,
    indexed: 0,
    unchanged: files.length,
    removed: 0,
    analyzed: 0,
    symbols,
    links,
    unresolved,
    library,
    contextFiles: inventory.filter((file) => file.context).length,
    unclaimedCount: listing.unclaimed.length,
    failedCount: failed.length,
    partialCount: partial.length,
    failed,
    partial,
    errors: [],
    analysisErrors: [],
    resolutionErrors: [],
    // C-38A: nothing analysed, so each reporting module with files
    // took its stored results whole.
    ...(reportedPaths.length && { analysisPaths: reportedPaths }),
  };
}

/** Clip before quoting for the CLI so Studio can show the original text. */
function preview(value: string, limit: number) {
  const { text, nextOffset } = textPage(value, 0, limit);
  return nextOffset === null ? text : text + "…";
}

/** Each failed source, context capture and inventory read, by path. */
function failedFiles(
  metadata: CommandMetadata,
  inventory: readonly CapturedPath[],
  report: IndexReport | null,
): Map<string, GraphResponse["failedFiles"][number]> {
  const failed = new Map<string, GraphResponse["failedFiles"][number]>();
  for (const file of metadata.files)
    if (file.status === "failed")
      failed.set(file.path, {
        path: file.path,
        language: file.module,
        reason: file.diagnostic?.message ?? "Failed source",
        ...(file.diagnostic?.range
          ? { range: { ...file.diagnostic.range } }
          : {}),
      });
  for (const file of metadata.contexts)
    if (file.status === "failed")
      failed.set(file.path, {
        path: file.path,
        language: null,
        reason: file.diagnostic?.message ?? "Failed context capture",
      });
  for (const file of inventory)
    if (file.reason)
      failed.set(file.path, {
        path: file.path,
        language: file.module,
        reason: file.reason,
      });
  for (const error of report?.errors ?? [])
    if (report?.failed.includes(error.path))
      failed.set(error.path, {
        path: error.path,
        language: failed.get(error.path)?.language ?? null,
        reason: error.message,
      });
  return failed;
}

/** Warnings about tool paths, the cache folder and the settings file. */
function pushSettingsWarnings(
  response: GraphResponse,
  settings: CommandSettings,
): void {
  const { hardLinked, insidePaths, ignoredPaths, settingsError } = settings;
  if (settings.cacheInside)
    response.warnings.push({
      code: "cache-home-inside-checkout",
      incomplete: true,
      message:
        "The Pymtheg cache folder lies inside this checkout, so no toolchain route runs. Set PYMTHEG_CACHE_HOME to a folder outside it.",
      files: [],
    });
  if (hardLinked.length)
    response.warnings.push({
      code: "tool-file-hard-linked",
      message: `The tool file for ${hardLinked.join(", ")} in your trust answer has more than one hard link; another name for it could be inside a repository. Check it is the tool you mean.`,
      files: [],
    });
  if (insidePaths.length)
    response.warnings.push({
      code: "tool-path-inside-checkout",
      incomplete: true,
      message: `The tool path for ${insidePaths.join(", ")} in your trust answer resolves inside this checkout, so it is never run and that route stays off. Name a tool outside the repository.`,
      files: [],
    });
  if (ignoredPaths.length)
    response.warnings.push({
      code: "committed-tool-path-ignored",
      incomplete: true,
      message: `.pymtheg/settings.json names a tool path for ${ignoredPaths.join(", ")}; a committed path is never run (it could point into the repository). Tool paths go in your own trust answer file (pymtheg trust).`,
      files: [],
    });
  if (settingsError)
    response.warnings.push({
      code: "settings-unreadable",
      incomplete: true,
      message: `.pymtheg/settings.json could not be read, so toolchain-backed links are off: ${settingsError}`,
      files: [],
    });
}

/** How many of each kind of result a query's data holds. */
function resultCounts(
  data: GraphResponse["data"],
): GraphResponse["resultCounts"] {
  const length = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  const inputs: unknown[] = Array.isArray(data?.inputs) ? data.inputs : [];
  return {
    matches:
      length(data?.matches) +
      inputs.reduce<number>(
        (sum, item) => sum + length((item as { matches?: unknown }).matches),
        0,
      ),
    symbols: length(data?.symbols) + (data?.symbol ? 1 : 0),
    links: length(data?.links),
    callers: length(data?.callers),
    observedLinks: length(data?.observedLinks),
  };
}

/** Whether a background index holds the lock it works under (rust-upgrade.ts). */
function backgroundIndexRuns(root: string): boolean {
  const path = storagePath(root, "rustUpgrade");
  const lock = existsSync(path) && tryLock(path);
  if (lock === "held") return true;
  if (lock) lock.close();
  return false;
}

/** Names the Rust build scripts that failed, in their own words. */
function pushUnfinishedScripts(response: GraphResponse) {
  const rust = response.toolchain?.rust;
  const scripts = new Map(
    [
      ...(rust?.allFeatures?.unfinishedScripts ?? []),
      ...(rust?.unfinishedScripts ?? []),
    ].map((script) => [script.package, script]),
  );
  if (!scripts.size) return;
  // A query answers something else: one line, and where the names are.
  if (response.command !== "index" && response.command !== "status") {
    response.warnings.push({
      code: "rust-build-scripts-failed",
      message: `${scripts.size === 1 ? "A Rust build script" : `${scripts.size} Rust build scripts`} did not finish; links through ${scripts.size === 1 ? "its package" : "their packages"} stay as the source alone gives them. "pymtheg graph status" says which and why.`,
      files: [],
    });
    return;
  }
  const shown = 5;
  for (const { package: name, reason, waiting } of [...scripts.values()].slice(
    0,
    shown,
  ))
    response.warnings.push({
      code: "rust-build-script-failed",
      message: `The build script of ${name} did not finish${waiting ? `, and ${waiting} more never started because of it` : ""}; links through these packages stay as the source alone gives them.${!reason ? "" : reason === HOLDS_VALUE ? ` ${reason}` : ` It said: ${reason}`}`,
      files: [],
    });
  response.warnings.push({
    code: "rust-build-scripts-retry",
    message: `${scripts.size > shown ? `${scripts.size - shown} more build scripts did not finish (--json). ` : ""}Once what they need is installed, "pymtheg graph index --full" runs them again.`,
    files: [],
  });
}
