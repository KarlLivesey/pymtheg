// SPDX-License-Identifier: MIT
// The graph command: checks the request, decides whether the stored graph is
// current, indexes when it is not, and answers from one store snapshot.
import { identity } from "../shared/identity.js";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  fingerprint,
  publishedFingerprint,
  readMetadata,
  type CommandCheckpoint,
  type CommandMetadata,
} from "./command-checkpoint.js";
import { findProjectRoot, storagePath } from "../storage/local.js";
import {
  completionKey,
  keptCheckpoint,
  keptFilter,
  keptFingerprint,
} from "./query-floor.js";
import { discoverLanguages, type LanguageRegistry } from "./registry.js";
import { openSqliteGraphStore, SqliteGraphStore } from "./store.js";
import type { IndexReport } from "./indexer.js";
import { sweepStaleRuns } from "./languages/rust/toolchain-run-folder.js";
import { sessionRegistry, type IndexSession } from "./session.js";
import { stage, stageSync } from "./work.js";
import { type CapturedPath, type StaleFile } from "./command-snapshot.js";
import type { QueryCommand } from "./command-queries.js";
import type { ToolchainState } from "./command-toolchain.js";
import type { DependencyAnswer, TrustState } from "../shared/config.js";
import {
  toolchainToolsDirectory,
  toolchainWorkDirectory,
} from "../project/local-trust.js";
import {
  dependencyGaps,
  dependencyWarning,
  type DependencyGap,
  type DependencyLanguage,
} from "../project/dependencies.js";
import {
  contextListing,
  routesCurrent,
  staleFilesOf,
  verifiedCompletion,
  type RouteInputs,
  type VerifiedCompletion,
} from "./commands-freshness.js";
import { runCommandIndex } from "./commands-index.js";
import { retryAfterTakeOver } from "./commands-retry.js";
import { indexTurn } from "./index-lock.js";
import { waitForLock, type RunLock } from "../storage/process-lock.js";
import { retryPending } from "./dependency-inputs.js";
import { commandResponse } from "./commands-response.js";
import {
  checkpointSettings,
  checkoutOf,
  loadCommandSettings,
  projectSourceFilter,
  rustSettingsMatch,
} from "./commands-settings.js";
import { filterSettings, namedContexts, nameOnly } from "./source-filter.js";
import {
  inventoryOf,
  registeredSource,
  walkedSource,
  type InventorySource,
} from "./live-inventory.js";
import { moduleCaller } from "./commands-tracking.js";
import * as graphStore from "./store.js";

/**
 * `sync` (auto-sync's own run) indexes what changed, as a query's sync
 * does, and answers nothing else.
 */
export type GraphCommand = "index" | "status" | "sync" | QueryCommand;
export interface GraphProgress {
  phase: string;
  done: number;
  total: number;
  path?: string;
  module?: string;
  /** What to tell a person in place of the phase and its count. */
  message?: string;
}
export interface GraphRequest {
  command: GraphCommand;
  args?: readonly string[];
  root?: string | undefined;
  noSync?: boolean;
  /** An `index` that reads and analyses every file again, as after a new
   * version. The CLI's alone. */
  full?: boolean;
  /** Set by the CLI for a full index, over all its runs: when it began. Rust
   * build scripts that did not finish before are run again. */
  scriptsSince?: number;
  /**
   * A sync that would start the Rust toolchain route publishes source-only
   * Rust answers instead (state `stale`, pending) unless the route's index
   * is cached; a later `index` without this runs the route.
   */
  rustSourceFirst?: boolean;
  /**
   * The Rust run with every feature on, which the settings do not ask for;
   * "nested": the runs of the packages below the root ("-others": as
   * `ToolchainRequest.rustNested`)
   * (cli/rust-second-run.ts), by one that has the turn of passes, as an
   * "over-source" `rustPass`. It does not hold auto-sync, which ends it at an
   * edit.
   */
  rustSecondRun?: boolean | "nested" | "nested-others";
  /** An `index` for the Rust route's pass, by one that has the turn of passes
   * (mcp/rust-upgrade.ts) and has published the source's links. Files that
   * changed since are published so too, without a pass, unless "at-once". */
  rustPass?: "over-source" | "at-once";
  /** A server started this index by itself. */
  rustAutomatic?: boolean;
  caseSensitive?: boolean;
  includePossible?: boolean;
  depth?: number | undefined;
  limit?: number | undefined;
  /**
   * This run's answers to the download question, per language; they win
   * over the remembered ones (graph.dependencies). Rust's "no" keeps the
   * index from fetching into Cargo's cache.
   */
  dependencyAnswers?: {
    [language in DependencyLanguage]?: DependencyAnswer | undefined;
  };
  /** MCP: keep the given answers in .pymtheg/settings.json. */
  rememberDependencies?: boolean;
  /**
   * Internal (link batches, code-links-select.ts): `symbol` answers each
   * input's matches (`inputs`), one or not, as it does for a selector that
   * names none or several; never set by the CLI or MCP.
   */
  eachInput?: boolean;
}
export interface GraphResponse {
  schema: "pymtheg.graph/v1";
  command: GraphCommand;
  root: string;
  indexExists: boolean;
  status: "ok" | "incomplete" | "ambiguous" | "not-found" | "bounded";
  exitCode: number;
  sync: {
    mode: "index" | "updated" | "unchanged" | "disabled" | "status";
    durationMs: number | null;
    /** The store's revision the answer reads (auto-sync); null without a store. */
    revision: number | null;
    report: IndexReport | null;
    complete: boolean;
  };
  modules: {
    id: string;
    version: string;
    indexedVersions: string[];
    files: number;
  }[];
  counts: {
    files: number;
    symbols: number;
    links: number;
    failed: number;
    partial: number;
    unresolved: number;
    /** Links whose only target is a library outside the project. */
    library: number;
  };
  failedFiles: {
    path: string;
    language: string | null;
    reason: string;
    range?: { start: number; end: number };
  }[];
  staleFiles: StaleFile[];
  /** A query answered before any index has completed (the first index is
   * still running, or none ran): how many of the current source files the
   * store holds. What the answer lacks may be in the others. */
  partial?: { indexedFiles: number; totalFiles: number };
  /** The first index has not finished: symbols and links come from each
   * file's syntax, and no link has a target yet. */
  syntaxOnly?: true;
  /** `incomplete`: the answer may be incomplete or wrong because of what
   * the warning names (a link check does not pass while one is present);
   * without it the warning only informs. */
  warnings: {
    code: string;
    message: string;
    files: string[];
    /** Bounded display text from one file in this warning, never a selector. */
    example?: { path: string; reason: string };
    incomplete?: boolean;
  }[];
  truncated: boolean;
  limit: number;
  resultCounts: {
    matches: number;
    symbols: number;
    links: number;
    callers: number;
    observedLinks: number;
  };
  data: Record<string, unknown> | null;
  /**
   * Trusted toolchain routes for languages in the captured source inventory;
   * absent when no permitted route is active.
   */
  toolchain?: ToolchainState;
  /**
   * D22: the trust that applies on this machine, for an initialised project:
   * its local answer, "source-only" when the committed settings bind it, or
   * "unanswered" (nothing runs) with trustAnswer saying how to answer.
   */
  trust?: TrustState;
  trustAnswer?: string;
  /**
   * graph index: install roots whose declared packages are not downloaded,
   * with the project's own command to download them (absent when none).
   */
  dependencies?: DependencyGap[];
}
export interface GraphExecutionOptions {
  signal?: AbortSignal;
  /**
   * graph index: settles the packages the inventory shows are not
   * downloaded (downloading as answered) and returns the answers the run
   * uses. Called before anything is indexed; one that `waited` (a question
   * was asked, or a download ran) makes the command begin again with them.
   */
  settleDependencies?: (
    root: string,
    gaps: readonly DependencyGap[],
  ) => Promise<{
    answers: GraphRequest["dependencyAnswers"];
    waited: boolean;
  }>;
  progress?: ((progress: GraphProgress) => void) | undefined;
  /** Tests/embedders may supply a registry; the CLI always discovers production modules. */
  registry?: LanguageRegistry;
  /**
   * Auto-sync: the project's inventory kept current by a watcher's notices
   * (live-inventory.ts), read in place of walking the tree.
   */
  inventory?: InventorySource;
  /**
   * C-45: a process that indexes more than once passes the same session: its
   * modules are loaded once, and each module may keep proved state between
   * runs (see IndexSession).
   */
  session?: IndexSession;
  /**
   * C-48: told when a call into a language module (or a toolchain) begins
   * (true), when the call has returned a promise that is being awaited
   * ("awaiting"), and when it has settled (false). During the call itself
   * the module may run for long without passing a cancellation checkpoint,
   * so a caller that must cancel promptly ends the work another way. While
   * its promise is awaited, a module that honours the abort signal (Rust's
   * phase worker, a toolchain's child process) is cancelled through it at
   * its next await. A module that runs long synchronous code between its
   * awaits marks it with `synchronousStretch` (sections.ts; Go marks its
   * link notes and its parse, Rust its parse): it is announced as `true`
   * again, and as "awaiting" when it ends. Unmarked synchronous code between
   * awaits is not covered: the abort takes effect at the module's next
   * await or when it settles. The abort signal is checked after the call is announced,
   * so a cancellation set before it is never missed.
   */
  onModuleCall?: (inside: boolean | "awaiting") => void;
  /**
   * Holds the project's running auto-sync while this command writes the
   * index, so the two never take the store from each other with neither
   * finishing (C-62); resolves once auto-sync is not writing, with the
   * release. Auto-sync's own syncs are never held. By default the shared
   * daemon, when one runs (none is started).
   */
  holdSync?: (root: string) => Promise<() => Promise<void>>;
  /** This command already holds auto-sync (`holdSync`), and the lock of who
   * indexes (index-lock.ts). */
  syncHeld?: boolean;
  /**
   * A run another run took the store from runs again (commands-retry.ts),
   * unless false: then the command is one run, and reports the take-over
   * (C-62's ownership tests watch single runs).
   */
  retryTakeOver?: boolean;
  /** False: takes no notice of who else is indexing, as a release before this
   * lock and a file system without locks do (index-lock.ts). Tests alone. */
  indexLock?: boolean;
}
const arity: Record<GraphCommand, number> = {
  index: 0,
  status: 0,
  sync: 0,
  search: 1,
  symbol: 1,
  callers: 1,
  callees: 1,
  path: 2,
  impact: 1,
  file: 1,
  uses: 1,
  explore: 1,
  references: 1,
  implementations: 1,
};
/** The project folder a request names, or why it cannot be used. */
async function projectFolder(root: string | undefined): Promise<string> {
  try {
    return await realpath(root ?? ".");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw Error(
      `Project folder not found: ${root ?? "."}. Check --root, or run the command inside the project.`,
      { cause: error },
    );
  }
}
/** What each action takes on the command line, for the usage a wrong count gets. */
const GRAPH_ARGUMENTS: Record<GraphCommand, string> = {
  index: "",
  status: "",
  sync: "",
  search: "TEXT",
  symbol: "SELECTOR",
  callers: "SELECTOR",
  callees: "SELECTOR",
  path: "FROM TO",
  impact: "SELECTOR",
  file: "PATH",
  uses: "UNIT [SYMBOL]",
  explore: "SELECTOR...",
  references: "SELECTOR",
  implementations: "SELECTOR",
};
/** explore takes one to this many selectors. */
export const EXPLORE_SELECTORS = 8;

/** Whether the index was written since `seen` was read from `store`
 * (null: there was no index then). */
async function indexMoved(
  path: string,
  store: SqliteGraphStore | null,
  seen: number | null,
) {
  if (store) return graphStore.indexRevision(store) !== seen;
  try {
    return (await lstat(path)).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Loaded only when a command writes the index. */
const holdRunningDaemon = async (root: string) =>
  (await import("../mcp/graph-daemon-client.js")).holdRunningDaemon(root);

/** Data-only entry point for CLI and future MCP wrappers. No stdout/stderr or module execution of project code. */
export function executeGraph(
  request: GraphRequest,
  options: GraphExecutionOptions = {},
): Promise<GraphResponse> {
  if (options.retryTakeOver === false)
    return executeGraphOnce(request, options);
  return retryAfterTakeOver(
    async () =>
      storagePath(findProjectRoot(await projectFolder(request.root)), "graph"),
    () => executeGraphOnce(request, options),
    options.signal ?? new AbortController().signal,
  );
}

async function executeGraphOnce(
  request: GraphRequest,
  options: GraphExecutionOptions,
): Promise<GraphResponse> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  if (
    !(request.command in arity) ||
    ((request.args?.length ?? 0) !== arity[request.command] &&
      // uses <unit> [symbol]
      !(request.command === "uses" && request.args?.length === 2) &&
      !(
        request.command === "explore" &&
        (request.args?.length ?? 0) >= 1 &&
        request.args!.length <= EXPLORE_SELECTORS
      ) &&
      // symbol of each of several selectors (`eachInput`, link batches)
      !(
        request.command === "symbol" &&
        request.eachInput &&
        (request.args?.length ?? 0) >= 1
      ))
  )
    throw Error(
      request.command in arity
        ? `Use: ${identity.cli} graph ${request.command}${GRAPH_ARGUMENTS[request.command] ? " " + GRAPH_ARGUMENTS[request.command] : ""}`
        : "Invalid graph subcommand or argument count",
    );
  const depth = request.depth ?? 5,
    limit = request.limit ?? 1000;
  if (!Number.isInteger(depth) || depth < 0 || depth > 100)
    throw Error("Graph depth must be an integer from 0 to 100");
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000)
    throw Error("Graph limit must be an integer from 1 to 10000");
  const input = await projectFolder(request.root);
  if (!(await lstat(input)).isDirectory())
    throw Error("Graph root must be a directory");
  const root = findProjectRoot(input);
  const path = storagePath(root, "graph"); // Includes the same legacy-layout/symlink refusal as init/studio.
  let exists = false;
  try {
    exists = (await lstat(path)).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const registry = options.session
    ? await stage("command.modules", () => sessionRegistry(options.session!))
    : (options.registry ?? (await stage("command.modules", discoverLanguages)));
  // Auto-sync: a live inventory this process keeps for the project (with
  // the production modules it was captured for).
  if (
    !options.inventory &&
    !options.registry &&
    !options.session?.injectedRegistry
  ) {
    const source = registeredSource(root);
    if (source) options = { ...options, inventory: source };
  }
  // An explicit index first verifies on a read-only connection, which
  // writes nothing to the file (C-33). It opens the writable store only if
  // it has to index.
  const verifyFirst =
    request.command === "index" &&
    !request.full &&
    !options.registry &&
    !options.session?.injectedRegistry;
  let store: SqliteGraphStore | null = null;
  let oldMessages = false;
  if (exists)
    try {
      store = stageSync("command.sqliteOpen", () =>
        openSqliteGraphStore(path, undefined, {
          readOnly:
            request.command === "status" ||
            (!!request.noSync && request.command !== "index") ||
            verifyFirst,
        }),
      );
    } catch (error) {
      // A store another process is creating reads as no index yet
      // (auto-sync); the writable store reports any other problem, or
      // prepares the file, when indexing.
      if (error instanceof graphStore.GraphIndexUnborn) exists = false;
      else if (!verifyFirst) throw error;
    }
  try {
    // An auto-sync snapshot names its tree: what was derived from it for
    // the previous query here is kept until a notice gives a new one.
    const snapshotKey = options.inventory?.key?.();
    const sourceFilter = await keptFilter(root, snapshotKey, () =>
      projectSourceFilter(root),
    );
    const previousState = stageSync("command.checkpointRead", () =>
      keptCheckpoint(store),
    );
    let metadata =
      previousState ?? stageSync("command.metadata", () => readMetadata(store));
    nameOnly(sourceFilter, namedContexts(metadata.contexts));
    const keptUnder = snapshotKey && completionKey(store);
    const tree =
      options.inventory ??
      walkedSource(root, registry, sourceFilter, {
        path: storagePath(root, "knownFiles"),
        fresh: request.full === true,
        // What only reads writes nothing.
        keep: request.command !== "status" && !request.noSync,
      });
    const checkDependencies = request.command === "index";
    const scan = contextListing(metadata, checkDependencies);
    let inventory = await stage("command.inventory", () =>
      inventoryOf(root, registry, signal, scan.collect, sourceFilter, tree),
    );
    // Only dependency checks need all paths, including unclaimed lockfiles.
    // Keep them with the walk that found them, even after a download.
    const walked = checkDependencies
      ? inventory.map((file) => file.path).concat(scan.listing.unclaimed)
      : undefined;
    if (checkDependencies && options.settleDependencies && !options.syncHeld) {
      const gaps = await stage("command.dependencies", async () =>
        dependencyGaps(
          // The settings are read once it is known what is downloaded.
          await checkoutOf(root),
          walked,
        ),
      );
      if (gaps.length) {
        const { answers, waited } = await options.settleDependencies(
          root,
          gaps,
        );
        if (answers) request = { ...request, dependencyAnswers: answers };
        // Whatever was read above may have changed meanwhile: the tree, what
        // is ignored, the settings, the index.
        if (waited) {
          if (store) graphStore.close(store);
          store = null;
          const { settleDependencies, inventory, ...rest } = options;
          void [settleDependencies, inventory];
          return await executeGraphOnce(request, rest);
        }
      }
    }
    const captured = staleFilesOf(
      root,
      inventory,
      metadata,
      registry,
      scan.arrivals(),
      sourceFilter,
    );
    let stale = captured.stale;
    const restamped = captured.restamped;
    const retryable = metadata.files.some(
      (file) => file.status === "failed" && !file.cacheable,
    );
    const settings = await loadCommandSettings(root, inventory);
    const { toolchains } = settings;
    const toolchainOn = Object.keys(toolchains).length > 0;
    const rustSettingsCurrent = () =>
      rustSettingsMatch(root, settings.rustSettingsHash);
    const recordedSettings = {
      ...checkpointSettings(settings),
      ...filterSettings(sourceFilter),
    };
    const configuration = registry.modules.map((m) => ({
      id: m.id,
      version: m.version,
      extensions: m.extensions,
      filenames: m.filenames ?? [],
      patterns: m.patterns ?? [],
      contextFiles: m.contextFiles ?? [],
    }));
    // The snapshot's tree against the stored record, kept while both last.
    const queried = inventory;
    /** The completion this command's run published (its answer's record). */
    let published: CommandCheckpoint | null = null;
    const fingerprintOf = (
      projectId: string | undefined,
      inventory: CapturedPath[],
      metadata: CommandMetadata,
    ) =>
      (metadata === published
        ? publishedFingerprint(
            published,
            projectId,
            configuration,
            recordedSettings,
            inventory,
          )
        : undefined) ??
      keptFingerprint(
        keptUnder && inventory === queried && metadata === previousState
          ? `${keptUnder}\u0000${snapshotKey}\u0000${projectId}\u0000${JSON.stringify([configuration, recordedSettings])}`
          : undefined,
        () =>
          fingerprint(
            projectId,
            configuration,
            recordedSettings,
            inventory,
            metadata,
            // Checked records: rows equal to theirs reuse their hashes.
            published ?? previousState,
          ),
      );
    const complete =
      previousState?.fingerprint ===
      fingerprintOf(store?.projectId, inventory, metadata);
    const moduleCall = moduleCaller(signal, options.onModuleCall);
    const route: RouteInputs = {
      root,
      registry,
      inventory,
      settings,
      // D22: outside the checkout (the user's cache folder), never in it.
      toolchainDirectory: toolchainOn ? toolchainWorkDirectory(root) : "",
      toolsDirectory: toolchainOn ? toolchainToolsDirectory() : "",
      signal,
      // A toolchain runs outside this process, between checkpoints.
      toolchainCall: (call) => moduleCall(call),
    };
    // Also where nothing changed, and so no run comes to it.
    if (request.command === "index" && settings.toolchains.rust !== undefined)
      await sweepStaleRuns(join(route.toolchainDirectory, "rust"));
    let verified: VerifiedCompletion | null = null;
    if (
      verifyFirst &&
      store &&
      complete &&
      !retryable &&
      !restamped &&
      // A dependency a run could not get is retried by the next index.
      !retryPending(metadata.contexts) &&
      stale.length === 0
    ) {
      const reader = store;
      verified = await verifiedCompletion(
        reader,
        route,
        metadata.contexts,
        request,
        () => fingerprintOf(reader.projectId, inventory, metadata),
      );
    }
    const verifiedNoEdit = verified !== null;
    // A failure that is retried (an operational one: a module's internal
    // error, a compiler limit) is retried by the next explicit index; a
    // sync answers from the completed index, which names the file as failed.
    const wouldIndex =
      (request.command === "index" && !verifiedNoEdit) ||
      (request.command !== "status" &&
        !request.noSync &&
        (!exists || stale.length > 0 || !complete));
    let invalidatedRustKey: string | undefined;
    let toolchainCurrent = true;
    if (
      !(
        verifiedNoEdit ||
        wouldIndex ||
        !toolchainOn ||
        request.command === "status" ||
        request.noSync
      )
    )
      ({ current: toolchainCurrent, invalidatedRustKey } = await routesCurrent(
        route,
        previousState?.toolchain,
      ));
    const shouldIndex = wouldIndex || !toolchainCurrent;
    let report: IndexReport | null = null;
    let reportedToolchain: ToolchainState | undefined;
    let durationMs: number | null = null;
    if (shouldIndex) {
      const seen = store ? graphStore.indexRevision(store) : null;
      const graph = storagePath(root, "graph", true);
      const locks = options.indexLock !== false && !options.syncHeld;
      const query = !["index", "sync"].includes(request.command);
      const stored = () => {
        if (store) graphStore.close(store);
        store = null;
        return executeGraphOnce({ ...request, noSync: true }, options);
      };
      const waiting = () =>
        options.progress?.({
          phase: "waiting",
          done: 0,
          total: 0,
          message: `another index of this project is running; ${
            !query
              ? "this one waits for it, then does what is left"
              : store && !graphStore.atSyntaxLevel(store)
                ? "this waits for it (--no-sync answers at once from what is stored)"
                : "this waits for the first files it reads"
          }`,
        });
      // Before auto-sync is held: that waits for the end of its first index.
      if (locks && query && (!store || graphStore.atSyntaxLevel(store))) {
        const turn = await indexTurn(graph, query, signal, waiting);
        if (turn === "answers") return await stored();
        turn?.close();
      }
      const release =
        request.command === "sync" || options.syncHeld || request.rustSecondRun
          ? undefined
          : await (options.holdSync ?? holdRunningDaemon)(root);
      let lock: RunLock | undefined;
      // A pass over links that are published gives the turn back until it has
      // something to publish itself, and waits for no one but another pass.
      // One that has begun to write keeps it: its graph is not whole.
      const pass = async <T>(run: () => Promise<T>): Promise<T> => {
        if (!lock || store?.run !== undefined) return run();
        lock.close();
        lock = undefined;
        const other =
          request.rustPass || request.rustSecondRun
            ? undefined
            : await waitForLock(storagePath(root, "rustUpgrade", true), signal);
        try {
          return await run();
        } finally {
          other?.close();
          const turn = await indexTurn(graph, false, signal);
          if (turn !== "answers") lock = turn;
        }
      };
      let indexed: Awaited<ReturnType<typeof runCommandIndex>>;
      try {
        if (locks) {
          const turn = await indexTurn(graph, query, signal, waiting);
          if (turn === "answers") return await stored();
          lock = turn;
        }
        // Someone may have indexed while this command waited: decide again
        // under the lock, so that index is used, not repeated.
        if ((release || lock) && (await indexMoved(path, store, seen))) {
          if (store) graphStore.close(store);
          store = null;
          return await executeGraphOnce(request, {
            ...options,
            syncHeld: true,
          });
        }
        if (verifyFirst && store) {
          graphStore.close(store);
          store = null;
        }
        store ??= stageSync("command.sqliteOpen", () =>
          openSqliteGraphStore(storagePath(root, "graph", true)),
        );
        indexed = await runCommandIndex({
          request,
          options,
          signal,
          root,
          path,
          registry,
          store,
          tree,
          inventory,
          metadata,
          stale,
          settings,
          configuration,
          checkpointSettings: recordedSettings,
          sourceFilter,
          toolchainDirectory: route.toolchainDirectory,
          toolsDirectory: route.toolsDirectory,
          moduleCall,
          rustSettingsCurrent,
          pass,
          fingerprintOf,
          invalidatedRustKey,
        });
      } finally {
        lock?.close();
        await release?.();
      }
      ({
        report,
        reportedToolchain,
        durationMs,
        inventory,
        metadata,
        stale,
        published,
      } = indexed);
      invalidatedRustKey = indexed.invalidatedRustKey;
      exists = true;
    }
    const finish = (): GraphResponse =>
      commandResponse({
        request,
        signal,
        root,
        registry,
        store,
        exists,
        shouldIndex,
        verified,
        listing: scan.listing,
        inventory,
        stale,
        depth,
        limit,
        report,
        durationMs,
        reportedToolchain,
        invalidatedRustKey,
        settings,
        rustSettingsCurrent,
        fingerprintOf,
      });
    const response = store
      ? graphStore.readCommandSnapshot(store, finish)
      : finish();
    if (walked) {
      const gaps = await stage("command.dependencies", () =>
        dependencyGaps(
          { root, trusted: settings.effectiveTrust === "trusted" },
          walked,
        ),
      );
      if (gaps.length) {
        response.dependencies = gaps;
        response.warnings.push(
          dependencyWarning(gaps, settings.effectiveTrust === "trusted"),
        );
      }
    }
    if (verifiedNoEdit && response.sync.report) {
      const total = response.sync.report.claimed;
      options.progress?.({ phase: "complete", done: total, total });
    }
    // Any index or sync, also one that changed nothing.
    oldMessages =
      (shouldIndex || ["index", "sync"].includes(request.command)) &&
      response.sync.complete &&
      !!store &&
      graphStore.holdsOldMessages(store);
    return response;
  } finally {
    stageSync("command.sqliteClose", () => {
      if (store) graphStore.close(store);
    });
    if (oldMessages) graphStore.forgetOldMessages(path);
  }
}
