// SPDX-License-Identifier: MIT
import { awaitingModuleCall } from "./sections.js";
import { readFileSync } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import {
  checkpointSchema,
  checkpointFrom,
  readCheckpoint,
  readMetadata,
  fingerprint,
} from "./command-checkpoint.js";
import { checkDependencyInputs } from "./dependency-inputs.js";
import { contentHash } from "./identity.js";
import { performance } from "node:perf_hooks";
import { findProjectRoot, storagePath } from "../storage/local.js";
import { discoverLanguages, LanguageRegistry } from "./registry.js";
import { SqliteGraphStore } from "./store.js";
import { indexProject, type IndexReport } from "./indexer.js";
import type { IndexSession, SessionRun } from "./session.js";
import type { LanguageModule, ToolchainRequest } from "./types.js";
import { stage, stageSync } from "./work.js";
import {
  captureInventory,
  changedFiles,
  type InventoryListing,
  type StaleFile,
} from "./command-snapshot.js";
import { queryGraph, type QueryCommand } from "./command-queries.js";
import {
  goToolchainKey,
  rustToolchainKey,
  toolchainState,
  type ToolchainState,
} from "./command-toolchain.js";
import { loadConfig } from "../project/config.js";
import {
  committedToolPaths,
  graphToolchains,
  localRustInputs,
  type RustInputs,
  trustState,
  type TrustState,
} from "../shared/config.js";
import {
  cacheInsideCheckout,
  readLocalTrust,
  toolchainWorkDirectory,
  toolInsideCheckout,
} from "../project/local-trust.js";
import { readWorkspace } from "../project/workspace.js";
import { trustAnswerHow } from "../project/trust.js";

/** A property read through a store proxy that can be called as a method. */
const isMethod = (value: unknown): value is (...args: unknown[]) => unknown =>
  typeof value === "function";

export type GraphCommand = "index" | "status" | QueryCommand;
export interface GraphProgress {
  phase: string;
  done: number;
  total: number;
  path?: string;
  module?: string;
}
export interface GraphRequest {
  command: GraphCommand;
  args?: readonly string[];
  root?: string | undefined;
  noSync?: boolean;
  caseSensitive?: boolean;
  includePossible?: boolean;
  depth?: number | undefined;
  limit?: number | undefined;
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
    ambiguous: number;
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
  warnings: { code: string; message: string; files: string[] }[];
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
}
export interface GraphExecutionOptions {
  signal?: AbortSignal;
  progress?: ((progress: GraphProgress) => void) | undefined;
  /** Tests/embedders may supply a registry; the CLI always discovers production modules. */
  registry?: LanguageRegistry;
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
}
const arity: Record<GraphCommand, number> = {
  index: 0,
  status: 0,
  search: 1,
  symbol: 1,
  callers: 1,
  callees: 1,
  path: 2,
  impact: 1,
  file: 1,
  uses: 1,
};

/** Data-only entry point for CLI and future MCP wrappers. No stdout/stderr or module execution of project code. */
export async function executeGraph(
  request: GraphRequest,
  options: GraphExecutionOptions = {},
): Promise<GraphResponse> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  if (
    !(request.command in arity) ||
    ((request.args?.length ?? 0) !== arity[request.command] &&
      // uses <unit> [symbol]
      !(request.command === "uses" && request.args?.length === 2))
  )
    throw Error("Invalid graph subcommand or argument count");
  const depth = request.depth ?? 5,
    limit = request.limit ?? 1000;
  if (!Number.isInteger(depth) || depth < 0 || depth > 100)
    throw Error("Graph depth must be an integer from 0 to 100");
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000)
    throw Error("Graph limit must be an integer from 1 to 10000");
  const input = await realpath(request.root ?? ".");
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
    ? await stage("command.modules", () => options.session!.registry())
    : (options.registry ?? (await stage("command.modules", discoverLanguages)));
  // An explicit index first verifies on a read-only connection, which
  // writes nothing to the file (C-33). It opens the writable store only if
  // it has to index.
  const verifyFirst =
    request.command === "index" &&
    !options.registry &&
    !options.session?.injectedRegistry;
  let store: SqliteGraphStore | null = null;
  if (exists)
    try {
      store = stageSync(
        "command.sqliteOpen",
        () =>
          new SqliteGraphStore(path, undefined, {
            readOnly:
              request.command === "status" ||
              (!!request.noSync && request.command !== "index") ||
              verifyFirst,
          }),
      );
    } catch (error) {
      // The writable store reports it, or prepares the file, when indexing.
      if (!verifyFirst) throw error;
    }
  let sessionRun: SessionRun | undefined;
  try {
    const listing: InventoryListing = {
      discovered: 0,
      unclaimed: [],
      ignoredSymlinks: [],
    };
    let inventory = await stage("command.inventory", () =>
      captureInventory(
        root,
        registry,
        signal,
        request.command === "index" ? listing : undefined,
      ),
    );
    const previousState = stageSync("command.checkpointRead", () =>
      readCheckpoint(store),
    );
    let metadata =
      previousState ?? stageSync("command.metadata", () => readMetadata(store));
    // An installed input whose bytes are unchanged but whose stamp moved
    // (a hard link, a permission change) is no change, but the index records
    // the new stamp as a cold index would (C-22), so it is not verified.
    let restamped = false;
    const staleFiles = () => {
      const inputs = checkDependencyInputs(root, metadata.contexts);
      restamped = inputs.restamped;
      return [
        ...changedFiles(inventory, metadata, registry),
        ...inputs.changed.map((path) => ({
          path,
          change: "context" as const,
        })),
      ];
    };
    let stale = staleFiles();
    const retryable = metadata.files.some(
      (file) => file.status === "failed" && !file.cacheable,
    );
    // The opt-in toolchain route (W3-L2). No settings file is off; an
    // unreadable one is off too, with a warning.
    let toolchains: Record<string, boolean | string> = {};
    let rustManifest: string | undefined;
    // C-109: this machine's declared Rust compiler inputs, and their digest.
    let rustInputs: RustInputs | undefined;
    let rustSettingsHash: string | null = null;
    let settingsError: string | null = null;
    // D22: the trust that applies on this machine, reported for an
    // initialised project. Only the local answer can turn routes on.
    let trust: TrustState | undefined;
    let effectiveTrust: TrustState = "unanswered";
    let ignoredPaths: string[] = [];
    const insidePaths: string[] = [];
    const hardLinked: string[] = [];
    let cacheInside = false;
    try {
      const { config, hash } = await loadConfig(root);
      const local = await readLocalTrust(root);
      effectiveTrust = trustState(config, local);
      toolchains = graphToolchains(config, local);
      rustInputs = localRustInputs(config, local);
      ignoredPaths = committedToolPaths(config);
      // Trust permits routes; only captured source activates them. Filter
      // before tool checks and checkpoint settings so absent languages do
      // not launch tools or appear as unavailable routes in graph answers.
      const languages = new Set(inventory.map((file) => file.module));
      for (const key of Object.keys(toolchains))
        if (!languages.has(key)) delete toolchains[key];
      // Defence in depth (D22): a tool path that resolves inside the
      // checkout is the repository's code; it is never run, even when the
      // user's own configuration names it. The route stays off.
      // The cache folder holds the routes' helpers and facts: one inside the
      // checkout would let the repository supply them, so no route runs.
      if (Object.keys(toolchains).length && (await cacheInsideCheckout(root))) {
        toolchains = {};
        cacheInside = true;
      }
      for (const [key, setting] of Object.entries(toolchains)) {
        if (typeof setting !== "string") continue;
        if (await toolInsideCheckout(setting, root)) {
          delete toolchains[key];
          insidePaths.push(key);
        } else if (((await stat(setting).catch(() => null))?.nlink ?? 1) > 1)
          // A second name for the same file could live in the checkout.
          hardLinked.push(key);
      }
      if (
        toolchains.rust !== undefined &&
        !inventory.some((file) => file.context && file.path === "Cargo.toml")
      ) {
        rustManifest = config.graph?.rustManifest;
        if (rustManifest !== undefined) rustSettingsHash = hash;
      }
      if (await readWorkspace(root).catch(() => null)) trust = effectiveTrust;
    } catch (error) {
      settingsError = error instanceof Error ? error.message : String(error);
    }
    const toolchainOn = Object.keys(toolchains).length > 0;
    const rustSettingsCurrent = () => {
      if (rustSettingsHash === null) return true;
      try {
        return (
          contentHash(readFileSync(storagePath(root, "settings"))) ===
          rustSettingsHash
        );
      } catch {
        return false;
      }
    };
    const settings = {
      excludes: [".git", "node_modules", ".codegraph", ".pymtheg"],
      // Trust is a session/checkpoint boundary even with no active routes.
      // Persist only the effective enum, never the local answer's details.
      trust: effectiveTrust,
      toolchains: toolchainOn ? toolchains : "disabled",
      ...(rustManifest === undefined ? {} : { rustManifest }),
      // C-109: only the declaration's digest; its proof is in the route key.
      ...(rustInputs && toolchains.rust !== undefined
        ? { rustInputs: contentHash(Buffer.from(JSON.stringify(rustInputs))) }
        : {}),
    };
    const configuration = registry.modules.map((m) => ({
      id: m.id,
      version: m.version,
      extensions: m.extensions,
      filenames: m.filenames ?? [],
      patterns: m.patterns ?? [],
      contextFiles: m.contextFiles ?? [],
    }));
    const currentFingerprint = () =>
      fingerprint(
        store?.projectId,
        configuration,
        settings,
        inventory,
        metadata,
      );
    const complete = previousState?.fingerprint === currentFingerprint();
    // A module's or a toolchain's call (C-48): "inside" while the call
    // itself runs, "awaiting" while the promise it returned is awaited.
    const moduleCall = async <T>(call: () => T | Promise<T>): Promise<T> => {
      options.onModuleCall?.(true);
      let pending: T | Promise<T>;
      try {
        signal.throwIfAborted();
        pending = call();
      } catch (error) {
        options.onModuleCall?.(false);
        throw error;
      }
      options.onModuleCall?.("awaiting");
      // C-50: a synchronous stretch the module runs while awaited
      // (`synchronousStretch`) is announced as inside the call again.
      const removeListener = awaitingModuleCall(options.onModuleCall);
      try {
        return await pending;
      } finally {
        removeListener();
        options.onModuleCall?.(false);
      }
    };
    // A toolchain runs outside this process, between checkpoints.
    const toolchainCall = <T>(call: () => Promise<T>): Promise<T> =>
      moduleCall(call);
    // D22: outside the checkout (the user's cache folder), never in it.
    const toolchainDirectory = toolchainOn ? toolchainWorkDirectory(root) : "";
    // The completion and the analysis completion are read again in one
    // snapshot, which supplies the answer. The analysis completion names
    // each incremental module that owns a stored file, as an index run
    // records it (C-27).
    let verified: ReturnType<typeof checkpointFrom> = null;
    const rustSetting = toolchains.rust;
    if (
      verifyFirst &&
      store &&
      (!toolchainOn ||
        (rustSetting !== undefined && toolchains.go === undefined)) &&
      complete &&
      !retryable &&
      !restamped &&
      stale.length === 0
    ) {
      const reader = store;
      const verifyCompletion = () => {
        const snapshot = stageSync("command.checkpointRead", () =>
          reader.verifiedCommandState(),
        );
        if (!snapshot) return null;
        const state = checkpointFrom(snapshot.state, reader.projectId);
        if (!state || state.fingerprint !== currentFingerprint()) return null;
        const expected = new Map(
          registry.modules
            .filter(
              (module) =>
                module.incrementalAnalysis &&
                state.files.some((file) => file.module === module.id),
            )
            .map((module) => [module.id, module.version]),
        );
        const needsAnalysisRecord = expected.size > 0;
        return snapshot.analysisRecorded === needsAnalysisRecord &&
          snapshot.analysis.size === expected.size &&
          [...expected].every(
            ([id, version]) => snapshot.analysis.get(id) === version,
          )
          ? state
          : null;
      };
      const state = verifyCompletion();
      const rust = state?.toolchain?.rust;
      if (rustSetting === undefined) verified = state;
      else if (
        rust?.state === "used" &&
        rust.key &&
        rust.rustProbe &&
        rust.cacheIdentity
      ) {
        const current = await toolchainCall(() =>
          rustToolchainKey(
            root,
            rustSetting,
            inventory,
            registry.modules.find((module) => module.id === "rust")
              ?.contextFiles ?? [],
            toolchainDirectory,
            signal,
            rust.rustProbe,
            rustManifest,
            rustInputs,
            rust.cacheIdentity,
          ),
        );
        // Another command may have replaced the completion while the Rust
        // inputs and cache were being checked.
        if (current === rust.key) {
          const after = verifyCompletion();
          const afterRust = after?.toolchain?.rust;
          if (
            afterRust?.state === "used" &&
            afterRust.key === current &&
            afterRust.cacheIdentity === rust.cacheIdentity
          )
            verified = after;
        }
      }
    }
    const verifiedNoEdit = verified !== null;
    const wouldIndex =
      (request.command === "index" && !verifiedNoEdit) ||
      (request.command !== "status" &&
        !request.noSync &&
        (!exists || stale.length > 0 || retryable || !complete));
    // The toolchain's inputs (Go version, go.sum, local replace targets, Go
    // files the index does not capture) are outside the inventory: a query
    // that would otherwise be answered unchanged recomputes the Go route's
    // key (its fingerprint pass) and syncs unless it equals the recorded one.
    const recorded = previousState?.toolchain;
    let invalidatedRustKey: string | undefined;
    // Each enabled route's key, computed as its analysis would (C-43: Rust
    // without running rust-analyzer), against the recorded one.
    const routeCurrent = async (id: "go" | "rust"): Promise<boolean> => {
      const setting = toolchains[id];
      if (setting === undefined) return true;
      if (id === "rust" && recorded?.rust?.state === "stale") return true;
      const key = recorded?.[id]?.key;
      if (key === undefined) return false;
      const rust = id === "rust" ? recorded?.rust : undefined;
      if (rust?.state === "used" && !rust.rustProbe) {
        invalidatedRustKey = key;
        return false;
      }
      // A key that runs the toolchain goes through toolchainCall, as every
      // other toolchain call does.
      const current =
        (await toolchainCall(() =>
          id === "go"
            ? goToolchainKey(
                root,
                setting,
                inventory,
                toolchainDirectory,
                signal,
              )
            : rustToolchainKey(
                root,
                setting,
                inventory,
                registry.modules.find((m) => m.id === "rust")?.contextFiles ??
                  [],
                toolchainDirectory,
                signal,
                rust?.state === "used" ? rust.rustProbe : undefined,
                rustManifest,
                toolchains.rust !== undefined ? rustInputs : undefined,
              ),
        )) === key;
      if (!current && id === "rust" && recorded?.rust?.state === "used")
        invalidatedRustKey = key;
      return current;
    };
    const toolchainCurrent =
      verifiedNoEdit ||
      wouldIndex ||
      !toolchainOn ||
      request.command === "status" ||
      request.noSync
        ? true
        : (await routeCurrent("go")) && (await routeCurrent("rust"));
    const shouldIndex = wouldIndex || !toolchainCurrent;
    let report: IndexReport | null = null;
    let reportedToolchain: ToolchainState | undefined;
    let durationMs: number | null = null;
    if (shouldIndex) {
      if (verifyFirst && store) {
        store.close();
        store = null;
      }
      store ??= stageSync(
        "command.sqliteOpen",
        () => new SqliteGraphStore(storagePath(root, "graph", true)),
      );
      // No completion is removed up front: an index run removes it with its
      // claim, a commit of its own just before its first rows (C-62), so a
      // run that changes nothing writes nothing (C-6, C-22). A run that ends without completing
      // removes it below. The store refuses a completion if another index
      // run has begun writing since this one began; the data version, read
      // when the run has finished, covers writes after it.
      const currentStore = store;
      let captured = 0,
        parsed = 0;
      const total = inventory.filter((file) => file.module).length;
      const dirty = new Set(stale.map((file) => file.path));
      const retry = new Set(
        metadata.files
          .filter((file) => file.status === "failed" && !file.cacheable)
          .map((file) => file.path),
      );
      const parseTotal = inventory.filter(
        (file) =>
          file.module &&
          !file.reason &&
          (dirty.has(file.path) || retry.has(file.path)) &&
          registry.modules.find((m) => m.id === file.module)?.parse,
      ).length;
      const inModule = <T>(call: () => T | Promise<T>): Promise<T> =>
        moduleCall(call);
      let rustRefresh: ToolchainRequest["rustRefresh"];
      const tracked = new LanguageRegistry(
        registry.modules.map((module) => ({
          ...module,
          ...(module.parse
            ? {
                parse: async (
                  source: Parameters<NonNullable<typeof module.parse>>[0],
                ) => {
                  signal.throwIfAborted();
                  try {
                    return await inModule(() => module.parse!(source));
                  } finally {
                    options.progress?.({
                      phase: "parse",
                      done: ++parsed,
                      total: parseTotal,
                      path: source.path,
                      module: module.id,
                    });
                  }
                },
              }
            : {}),
          ...(module.analyze
            ? {
                analyze: async (
                  context: Parameters<NonNullable<typeof module.analyze>>[0],
                ) => {
                  signal.throwIfAborted();
                  options.progress?.({
                    phase: "analyze",
                    done: 0,
                    total: context.files.length,
                    module: module.id,
                  });
                  const result = await inModule(() => {
                    if (module.id !== "rust" || !rustRefresh)
                      return module.analyze!(context);
                    if (context.toolchain)
                      return module.analyze!({
                        ...context,
                        toolchain: { ...context.toolchain, rustRefresh },
                      });
                    // When trust or settings turn the route off, even an
                    // edit eligible for scoped analysis must clear every
                    // Rust toolchain record.
                    const { previousFiles: _previous, ...full } = context;
                    void _previous;
                    return module.analyze!(full);
                  });
                  options.progress?.({
                    phase: "analyze",
                    done: context.files.length,
                    total: context.files.length,
                    module: module.id,
                  });
                  return result;
                },
              }
            : {}),
          ...(module.resolve
            ? {
                resolve: async (
                  context: Parameters<NonNullable<typeof module.resolve>>[0],
                ) => {
                  signal.throwIfAborted();
                  options.progress?.({
                    phase: "resolve",
                    done: 0,
                    total: context.files.length,
                    module: module.id,
                  });
                  const result = await inModule(() => module.resolve!(context));
                  options.progress?.({
                    phase: "resolve",
                    done: context.files.length,
                    total: context.files.length,
                    module: module.id,
                  });
                  return result;
                },
              }
            : {}),
        })),
      );
      const adapter = new Proxy(currentStore, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          if (!isMethod(value)) return value;
          return (...args: unknown[]) => {
            signal.throwIfAborted();
            if (key === "verifyIndexCapture" && rustSettingsHash !== null) {
              const verify = args[0] as () => boolean;
              return currentStore.verifyIndexCapture(
                () => rustSettingsCurrent() && verify(),
              );
            }
            const result = value.apply(target, args);
            // C-45: kept state is confirmed against the completion record
            // the run's ownership baseline read, in the same snapshot; the
            // record read before the run began can be stale.
            if (key === "beginIndexRun") {
              const baseline = checkpointFrom(
                currentStore.baselineCommandState(),
                currentStore.projectId,
              );
              sessionRun?.confirm(baseline?.fingerprint ?? null);
              const rust = baseline?.toolchain?.rust;
              const state =
                rust?.state ?? currentStore.baselineRustToolchainState();
              if (state === "used")
                rustRefresh =
                  rust?.key && rust.rustProbe && rust.key !== invalidatedRustKey
                    ? { mode: "check", key: rust.key, probe: rust.rustProbe }
                    : { mode: "defer" };
              if (state === "stale" && request.command !== "index")
                rustRefresh = { mode: "defer" };
            }
            return result;
          };
        },
      });
      const started = performance.now();
      options.progress?.({ phase: "inventory", done: 0, total });
      // C-45: what a session kept is used only if the store is as its last
      // completed run left it (the completion record, checked at the run's
      // baseline by `confirm`), for this project, store and configuration.
      sessionRun = options.session?.beginRun({
        root,
        store: path,
        projectId: currentStore.projectId,
        configuration,
        settings,
      });
      const run = sessionRun;
      const indexed = await indexProject(root, tracked, adapter, {
        excludeDirectories: [".pymtheg"],
        ...(run
          ? {
              kept: (module: LanguageModule) =>
                run.kept(module.id, module.version),
              ...(options.session?.keptInputBytes !== undefined
                ? { keptInputBytes: options.session.keptInputBytes }
                : {}),
            }
          : {}),
        onFileCompared: (path) => {
          signal.throwIfAborted();
          options.progress?.({
            phase: "inventory",
            done: ++captured,
            total,
            path,
          });
        },
        ...(options.signal || toolchainOn ? { signal } : {}),
        ...(toolchainOn
          ? {
              toolchains,
              toolchainDirectory,
              ...(rustManifest === undefined ? {} : { rustManifest }),
              ...(rustInputs && toolchains.rust !== undefined
                ? { rustInputs }
                : {}),
            }
          : {}),
      });
      report = indexed;
      signal.throwIfAborted();
      const dataVersion = store.commandDataVersion();
      if (toolchainOn) {
        reportedToolchain = toolchainState(toolchains, indexed.toolchains, () =>
          currentStore.toolchainLinkCounts("rust"),
        );
        if (
          reportedToolchain.rust?.state === "stale" &&
          rustRefresh?.mode === "check"
        )
          invalidatedRustKey = rustRefresh.key;
      }
      durationMs = performance.now() - started;
      exists = true;
      // A second hash check reports edits made during a long index instead of claiming freshness.
      inventory = await stage("command.inventory", () =>
        captureInventory(root, registry, signal),
      );
      metadata = await stage("command.metadata", () => readMetadata(store));
      stale = staleFiles();
      const pending = metadata.files.some(
        (f) => f.status === "failed" && !f.cacheable,
      );
      if (
        !stale.length &&
        rustSettingsCurrent() &&
        !pending &&
        !report.errors.length &&
        !report.analysisErrors.length &&
        !report.resolutionErrors.length
      )
        stageSync("command.checkpointWrite", () => {
          // A checkpoint just before the completion is written: a cancel
          // acknowledged by now leaves the index incomplete.
          signal.throwIfAborted();
          const written = currentStore.completeGraphCommandState(
            {
              schema: checkpointSchema,
              projectId: currentStore.projectId,
              configuration,
              settings,
              inventory,
              ...metadata,
              fingerprint: currentFingerprint(),
              ...(reportedToolchain ? { toolchain: reportedToolchain } : {}),
            },
            dataVersion,
          );
          if (written) sessionRun?.complete(currentFingerprint());
          return written;
        });
      else store.invalidateGraphCommandState();
      // A run that wrote no completion keeps nothing (see IndexSession).
      sessionRun?.abandon();
      options.progress?.({ phase: "complete", done: total, total });
    }
    const finish = (): GraphResponse => {
      const finalState = verifiedNoEdit
        ? verified
        : stageSync("command.checkpointRead", () => readCheckpoint(store));
      metadata = finalState ?? readMetadata(store);
      const trusted =
        finalState?.fingerprint === currentFingerprint() &&
        rustSettingsCurrent();
      const files = metadata.files;
      const contexts = metadata.contexts;
      if (verifiedNoEdit && trusted) {
        const { symbols, links, unresolved, ambiguous, library } =
          metadata.counts;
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
        report = {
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
          ambiguous,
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
        durationMs = 0;
      }
      const failed = new Map<string, GraphResponse["failedFiles"][number]>();
      for (const file of files)
        if (file.status === "failed")
          failed.set(file.path, {
            path: file.path,
            language: file.module,
            reason: file.diagnostic?.message ?? "Failed source",
            ...(file.diagnostic?.range ? { range: file.diagnostic.range } : {}),
          });
      for (const file of contexts)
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
      const response: GraphResponse = {
        schema: "pymtheg.graph/v1",
        command: request.command,
        root,
        indexExists: exists,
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
                  : shouldIndex
                    ? "updated"
                    : "unchanged",
          durationMs,
          report,
          complete: trusted,
        },
        modules: registry.modules.map((m) => ({
          id: m.id,
          version: m.version,
          indexedVersions: [
            ...new Set(
              files.filter((f) => f.module === m.id).map((f) => f.version),
            ),
          ].sort(),
          files: files.filter((f) => f.module === m.id).length,
        })),
        counts: metadata.counts,
        failedFiles: [...failed.values()].sort((a, b) =>
          a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
        ),
        staleFiles: stale,
        warnings: [],
        truncated: false,
        limit,
        resultCounts: {
          matches: 0,
          symbols: 0,
          links: 0,
          callers: 0,
          observedLinks: 0,
        },
        data: null,
      };
      if (trust) {
        response.trust = trust;
        if (trust === "unanswered") response.trustAnswer = trustAnswerHow;
      }
      const finalToolchain = finalState?.toolchain;
      const lastRust = finalState
        ? finalToolchain?.rust?.state
        : store?.lastRustToolchainState();
      // A no-sync query cannot rebuild known stale rows. An interrupted or
      // overtaken run can also leave rows with no matching completion.
      const withholdRust =
        (invalidatedRustKey !== undefined &&
          finalToolchain?.rust?.key === invalidatedRustKey) ||
        (finalToolchain?.rust?.state === "used" &&
          !finalToolchain.rust.rustProbe) ||
        ((!trusted || toolchains.rust === undefined) &&
          (lastRust === "used" ||
            (!finalState && reportedToolchain?.rust?.state === "used") ||
            (!finalState &&
              files.some((file) => file.module === "rust") &&
              store?.hasRustToolchainLinks() === true)));
      if (toolchainOn) {
        const state = finalToolchain ?? reportedToolchain;
        const rust = state?.rust;
        response.toolchain = {
          setting: toolchains,
          ...(toolchains.go === undefined
            ? {}
            : { go: state?.go ?? { state: "not-indexed" } }),
          ...(toolchains.rust === undefined
            ? {}
            : {
                rust:
                  verifiedNoEdit && rust?.state === "used"
                    ? { ...rust, cached: true }
                    : (rust ?? { state: "not-indexed" }),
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
          message:
            "Stored Rust toolchain links are stale. Sync the graph to get current source-only answers.",
          files: [],
        });
      }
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
      if (cacheInside)
        response.warnings.push({
          code: "cache-home-inside-checkout",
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
          message: `The tool path for ${insidePaths.join(", ")} in your trust answer resolves inside this checkout, so it is never run and that route stays off. Name a tool outside the repository.`,
          files: [],
        });
      if (ignoredPaths.length)
        response.warnings.push({
          code: "committed-tool-path-ignored",
          message: `.pymtheg/settings.json names a tool path for ${ignoredPaths.join(", ")}; a committed path is never run (it could point into the repository). Tool paths go in your own trust answer file (pymtheg trust).`,
          files: [],
        });
      if (settingsError)
        response.warnings.push({
          code: "settings-unreadable",
          message: `.pymtheg/settings.json could not be read, so toolchain-backed links are off: ${settingsError}`,
          files: [],
        });
      if (failed.size)
        response.warnings.push({
          code: "failed-files",
          message:
            "Failed files can hide declarations or affect resolution. Answers are incomplete; inspect every named file.",
          files: response.failedFiles.map((f) => f.path),
        });
      const partial = files
        .filter((file) => file.status === "partial")
        .map((file) => file.path);
      if (partial.length)
        response.warnings.push({
          code: "partial-files",
          message: "Partial files may have missing declarations.",
          files: partial,
        });
      if (stale.length)
        response.warnings.push({
          code: "stale-files",
          message:
            "Captured facts differ from current content or module versions; answers may be affected. Line/column values use the stored snapshot and may not match the current file.",
          files: stale.map((f) => f.path),
        });
      if (report?.analysisErrors.length || report?.resolutionErrors.length)
        response.warnings.push({
          code: "module-errors",
          message:
            "Some module phases failed; inspect sync.report. Unresolved links are not proof of absence.",
          files: [],
        });
      if (store && !trusted)
        response.warnings.push({
          code: "index-incomplete",
          message:
            "No matching completed command index is recorded for current inputs; sync is required before trusting stored answers.",
          files: [],
        });
      if (!store)
        response.warnings.push({
          code: "index-missing",
          message: "No graph index exists. Run graph index or enable sync.",
          files: [],
        });
      if (request.command === "status")
        response.data = {
          retryableFiles: files
            .filter((f) => f.status === "failed" && !f.cacheable)
            .map((f) => f.path),
        };
      else if (request.command !== "index" && store && !withholdRust) {
        // C-48 review: every store read of a query is a checkpoint, so a
        // cancel during query evaluation is acted on at the next read.
        const reading = store;
        const checkpointed = new Proxy(reading, {
          get(target, key) {
            const value: unknown = Reflect.get(target, key);
            if (!isMethod(value)) return value;
            return (...args: unknown[]) => {
              signal.throwIfAborted();
              return value.apply(target, args);
            };
          },
        });
        const query = queryGraph(
          checkpointed,
          request.command,
          request.args ?? [],
          depth,
          limit,
          request.caseSensitive ?? false,
          request.includePossible ?? false,
        );
        response.data = query.data;
        response.truncated = query.truncated;
        response.status = query.status;
      }
      if (
        ["callers", "impact", "path", "uses"].includes(request.command) &&
        response.counts.unresolved > 0
      )
        response.warnings.push({
          code: "unresolved-coverage",
          message:
            "Unresolved links may hide additional callers or paths; returned routes are observations, not a completeness proof.",
          files: [],
        });
      if (response.truncated)
        response.warnings.push({
          code: "query-bound",
          message:
            "Result reached a reported depth or result/node bound; omitted facts may exist.",
          files: [],
        });
      const data = response.data;
      const length = (value: unknown) =>
        Array.isArray(value) ? value.length : 0;
      const inputs: unknown[] = Array.isArray(data?.inputs) ? data.inputs : [];
      response.resultCounts = {
        matches:
          length(data?.matches) +
          inputs.reduce<number>(
            (sum, item) =>
              sum + length((item as { matches?: unknown }).matches),
            0,
          ),
        symbols: length(data?.symbols) + (data?.symbol ? 1 : 0),
        links: length(data?.links),
        callers: length(data?.callers),
        observedLinks: length(data?.observedLinks),
      };
      const executionFailure =
        failed.size > 0 ||
        partial.length > 0 ||
        !!report?.errors.length ||
        !!report?.analysisErrors.length ||
        !!report?.resolutionErrors.length ||
        (withholdRust && request.command !== "status") ||
        (request.command === "index" && !trusted) ||
        (request.command !== "status" && (!store || !finalState));
      if (executionFailure) {
        if (response.status === "ok") response.status = "incomplete";
        response.exitCode = 2;
      }
      return response;
    };
    const response = store ? store.readCommandSnapshot(finish) : finish();
    if (verifiedNoEdit && response.sync.report) {
      const total = response.sync.report.claimed;
      options.progress?.({ phase: "complete", done: total, total });
    }
    return response;
  } finally {
    // A run that failed or was aborted keeps nothing (no-op once complete).
    sessionRun?.abandon();
    stageSync("command.sqliteClose", () => store?.close());
  }
}
