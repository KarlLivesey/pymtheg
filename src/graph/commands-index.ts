// SPDX-License-Identifier: MIT
// The graph command's index run: progress, cancellation and session state
// around indexProject, then the completion it records when nothing changed.
import { performance } from "node:perf_hooks";
import {
  checkpointFrom,
  checkpointSchema,
  keepChecked,
  readMetadata,
  type CommandCheckpoint,
  type CommandMetadata,
} from "./command-checkpoint.js";
import { type CapturedPath, type StaleFile } from "./command-snapshot.js";
import {
  toolchainState,
  type ToolchainModuleState,
  type ToolchainState,
} from "./command-toolchain.js";
import type { GraphExecutionOptions, GraphRequest } from "./commands.js";
import { inventoryOf, type TreeSource } from "./live-inventory.js";
import {
  contextListing,
  rustKeyNow,
  rustSettled,
  staleFilesOf,
} from "./commands-freshness.js";
import {
  analysisSettingsKey,
  type CommandSettings,
} from "./commands-settings.js";
import {
  isMethod,
  trackedRegistry,
  type ModuleCall,
} from "./commands-tracking.js";
import { indexResultOptions } from "./index-options.js";
import { indexProject, type IndexReport } from "./indexer.js";
import type { LanguageRegistry } from "./registry.js";
import {
  abandonRun,
  beginSessionRun,
  completeRun,
  confirmRun,
  runKept,
  type SessionRun,
} from "./session.js";
import { loadSaved, placeSaved, saveKept } from "./session-saved.js";
import type { SourceFilter } from "./source-filter.js";
import { indexCounts } from "./store-storage.js";
import type { SqliteGraphStore } from "./store.js";
import type { LanguageModule, ToolchainRequest } from "./types.js";
import { stage, stageSync } from "./work.js";
import { noteGraphBefore, removeGraphBefore } from "../storage/graph.js";
import { dropLeftDecisions } from "./languages/rust/decisions-folder.js";
import { forgetTries } from "./languages/rust/toolchain-nested.js";
import { keepSecondRunTries } from "./rust-second-run.js";
import * as graphStore from "./store.js";

export interface CommandIndexInput {
  request: GraphRequest;
  options: GraphExecutionOptions;
  signal: AbortSignal;
  root: string;
  /** The graph store's path, which names the session's store. */
  path: string;
  registry: LanguageRegistry;
  store: SqliteGraphStore;
  /** Where the run and the check after it take the tree from. */
  tree: TreeSource;
  inventory: CapturedPath[];
  metadata: CommandMetadata;
  stale: readonly StaleFile[];
  settings: CommandSettings;
  /** The module and settings configuration a completion is recorded under. */
  configuration: unknown;
  checkpointSettings: unknown;
  sourceFilter: SourceFilter;
  toolchainDirectory: string;
  toolsDirectory: string;
  moduleCall: ModuleCall;
  rustSettingsCurrent: () => boolean;
  /** As `ToolchainRequest.pass`. */
  pass: <T>(run: () => Promise<T>) => Promise<T>;
  fingerprintOf: (
    projectId: string | undefined,
    inventory: CapturedPath[],
    metadata: CommandMetadata,
  ) => string;
  invalidatedRustKey: string | undefined;
}

export interface CommandIndexResult {
  report: IndexReport;
  reportedToolchain: ToolchainState | undefined;
  durationMs: number;
  /** The inventory, metadata and stale files captured after the run. */
  inventory: CapturedPath[];
  metadata: CommandMetadata;
  stale: StaleFile[];
  invalidatedRustKey: string | undefined;
  /** The completion this run published or found standing, decoded from
   * its stored text and checked; no caller holds it yet. */
  published: CommandCheckpoint | null;
}

/**
 * No completion is removed up front: an index run removes it with its
 * claim, a commit of its own just before its first rows (C-62), so a
 * run that changes nothing writes nothing (C-6, C-22). A run that ends without completing
 * removes it below. The store refuses a completion if another index
 * run has begun writing since this one began.
 */
export async function runCommandIndex(
  input: CommandIndexInput,
): Promise<CommandIndexResult> {
  const { request, options, signal, root, registry, settings } = input;
  const { toolchains, rustSettingsHash } = settings;
  const toolchainOn = Object.keys(toolchains).length > 0;
  const currentStore = input.store;
  let { inventory, metadata, invalidatedRustKey } = input;
  let published: CommandCheckpoint | null = null;
  let captured = 0;
  const total = inventory.filter((file) => file.module).length;
  const dirty = new Set(input.stale.map((file) => file.path));
  const retry = new Set(
    metadata.files
      .filter((file) => file.status === "failed" && !file.cacheable)
      .map((file) => file.path),
  );
  const filesToParse = (every: boolean) =>
    inventory.filter(
      (file) =>
        file.module &&
        !file.reason &&
        (every || dirty.has(file.path) || retry.has(file.path)) &&
        registry.modules.find((m) => m.id === file.module)?.parse,
    ).length;
  let parseTotal = filesToParse(false);
  const inModule = <T>(call: () => T | Promise<T>): Promise<T> =>
    input.moduleCall(call);
  let rustRefresh: ToolchainRequest["rustRefresh"];
  /** The settings of the completion the run's baseline read (`beginIndexRun`),
   * and what its Rust route said. */
  let baselineSettings: string | undefined;
  let baselineRust: ToolchainModuleState | undefined;
  /** What it said, where it stands and Rust was not analysed again. */
  let rustStood: ToolchainModuleState | undefined;
  const tracked = trackedRegistry(
    registry,
    signal,
    inModule,
    options.progress,
    () => parseTotal,
    () => captured,
    () => rustRefresh,
    input.pass,
  );
  const readCounts = indexCounts(currentStore, () =>
    graphStore.counts(currentStore),
  );
  const storage = graphStore.graphStorage(currentStore);
  storage.counts = readCounts;
  const adapter = new Proxy(storage, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (!isMethod(value)) return value;
      return (...args: unknown[]) => {
        signal.throwIfAborted();
        if (key === "verifyIndexCapture" && rustSettingsHash !== null) {
          const verify = args[0] as () => boolean;
          return graphStore.verifyIndexCapture(
            currentStore,
            () => input.rustSettingsCurrent() && verify(),
            args[1] as boolean | undefined,
          );
        }
        const result = value.apply(target, args);
        // C-45: kept state is confirmed against the completion record
        // the run's ownership baseline read, in the same snapshot; the
        // record read before the run began can be stale.
        if (key === "beginIndexRun") {
          const baseline = checkpointFrom(
            graphStore.baselineCommandState(currentStore),
            currentStore.projectId,
          );
          // The settings the run's baseline completion was recorded under.
          baselineSettings =
            baseline === null
              ? undefined
              : analysisSettingsKey(baseline.settings);
          baselineRust = baseline?.toolchain?.rust;
          if (sessionRun) {
            // A session that holds nothing for this completion may start
            // from what the last session on the store saved for it.
            loadSaved(
              sessionRun,
              baseline?.fingerprint ?? null,
              graphStore.baselineCompletionSequence(currentStore),
            );
            confirmRun(
              sessionRun,
              baseline?.fingerprint ?? null,
              graphStore.baselineState(currentStore),
            );
          }
          const rust = baseline?.toolchain?.rust;
          const state =
            rust?.state ?? graphStore.baselineRustToolchainState(currentStore);
          // An index makes a second pass that waits, and a run for a folder
          // whose last one failed; anything else leaves them.
          const second =
            request.command === "index" &&
            !request.rustSourceFirst &&
            (rust?.allFeatures?.state === "pending" ||
              !!rust?.roots?.some(({ again }) => again) ||
              !!request.rustSecondRun);
          if (state === "used" && !second)
            rustRefresh =
              rust?.key && rust.rustProbe && rust.key !== invalidatedRustKey
                ? {
                    mode: "check",
                    key: rust.key,
                    probe: rust.rustProbe,
                    ...(rust.roots ? { roots: rust.roots } : {}),
                  }
                : undefined;
          // Nothing to check against: a stale route, or one whose key went
          // with the completion that a stopped run took away. An index goes
          // on as a first one does.
          if (
            (state === "used" || state === "stale") &&
            !rustRefresh &&
            request.command !== "index"
          )
            rustRefresh = { mode: "defer" };
          // Source first: a run that would start the route uses its cache
          // or leaves it to a later index, so source answers come at once. A
          // pass whose files changed since does so too.
          rustRefresh ??=
            request.rustSourceFirst ||
            ((request.rustSecondRun || request.rustPass === "over-source") &&
              input.stale.length)
              ? { mode: "source-first" }
              : undefined;
          // As after a run that did not finish: nothing stored is taken for
          // unchanged.
          if (request.full || result === true) {
            parseTotal = filesToParse(true);
            return true;
          }
        }
        return result;
      };
    },
  });
  const started = performance.now();
  if (toolchains.rust !== undefined && request.full && !request.rustSecondRun) {
    forgetTries(input.toolchainDirectory);
    keepSecondRunTries(root, "nested", undefined);
  }
  options.progress?.({ phase: "inventory", done: 0, total });
  // C-45: what a session kept is used only if the store is as its last
  // completed run left it (the completion record, checked at the run's
  // baseline by `confirmRun`), for this project, store and configuration.
  if (options.session)
    await placeSaved(options.session, root, input.path, currentStore.projectId);
  const sessionRun: SessionRun | undefined = options.session
    ? beginSessionRun(options.session, {
        root,
        store: input.path,
        projectId: currentStore.projectId,
        configuration: input.configuration,
        settings: input.checkpointSettings,
      })
    : undefined;
  const run = sessionRun;
  try {
    const { tree } = input;
    const indexed = await indexProject(root, tracked, adapter, {
      settingsUnchanged: () =>
        baselineSettings !== undefined &&
        baselineSettings === analysisSettingsKey(input.checkpointSettings),
      toolchainStands: async (module) => {
        const recorded = baselineRust;
        if (
          !recorded ||
          module !== "rust" ||
          request.rustSecondRun ||
          !rustSettled(recorded)
        )
          return false;
        const now = await inModule(() =>
          rustKeyNow({ ...input, signal }, recorded),
        );
        if (now === recorded.key) rustStood = recorded;
        return now === recorded.key;
      },
      // Never with a toolchain route, which reads every source.
      ...(toolchainOn
        ? {}
        : {
            inventory: {
              capture: () => tree.capture(signal),
              ...(tree.notices && {
                current: (snapshot) => tree.notices!() === snapshot.notices,
              }),
            },
          }),
      sourceFilter: input.sourceFilter,
      ...indexResultOptions({
        explicitIndex: request.command === "index",
        rustAnswer: request.dependencyAnswers?.rust,
        settings:
          request.rustSecondRun === true
            ? { ...settings, rustAllFeatures: true }
            : settings,
        toolchainDirectory: input.toolchainDirectory,
        toolsDirectory: input.toolsDirectory,
      }),
      ...(request.scriptsSince === undefined
        ? {}
        : { scriptsSince: request.scriptsSince }),
      ...(request.rustSecondRun ? { inBackground: true } : {}),
      ...(request.rustAutomatic ? { automatic: true } : {}),
      ...(request.rustSecondRun === "nested" ? { rustNested: true } : {}),
      ...(request.rustSecondRun === "nested-others"
        ? { rustNested: "others" }
        : {}),
      ...(run
        ? {
            kept: (module: LanguageModule) =>
              runKept(run, module.id, module.version),
            ...(options.session?.keptInputBytes !== undefined
              ? { keptInputBytes: options.session.keptInputBytes }
              : {}),
          }
        : {}),
      onFileCompared: (path) => {
        signal.throwIfAborted();
        captured++;
        options.progress?.({
          phase: "inventory",
          done: captured,
          total,
          path,
        });
      },
      ...(options.signal || toolchainOn ? { signal } : {}),
    });
    const report = indexed;
    signal.throwIfAborted();
    let reportedToolchain: ToolchainState | undefined;
    if (toolchainOn) {
      reportedToolchain = toolchainState(toolchains, indexed.toolchains, () =>
        graphStore.toolchainLinkCounts(currentStore, "rust"),
      );
      if (rustStood) reportedToolchain.rust = rustStood;
      if (
        reportedToolchain.rust?.state === "stale" &&
        rustRefresh?.mode === "check"
      )
        invalidatedRustKey = rustRefresh.key;
    }
    // Without Rust or its toolchain, no pass comes for what one kept.
    if (!reportedToolchain?.rust) dropLeftDecisions(root);
    const durationMs = performance.now() - started;
    metadata = await stage("command.metadata", () =>
      readMetadata(currentStore, readCounts),
    );
    const scan = contextListing(metadata);
    // A second hash check reports edits made during a long index instead of claiming freshness.
    inventory = await stage("command.inventory", () =>
      inventoryOf(
        root,
        registry,
        signal,
        scan.collect,
        input.sourceFilter,
        input.tree,
      ),
    );
    const { stale } = staleFilesOf(
      root,
      inventory,
      metadata,
      registry,
      scan.arrivals(),
      input.sourceFilter,
    );
    const whole =
      input.rustSettingsCurrent() &&
      !report.errors.length &&
      !report.analysisErrors.length &&
      !report.resolutionErrors.length;
    if (!stale.length && whole)
      stageSync("command.checkpointWrite", () => {
        // A checkpoint just before the completion is written: a cancel
        // acknowledged by now leaves the index incomplete.
        signal.throwIfAborted();
        const fingerprint = input.fingerprintOf(
          currentStore.projectId,
          inventory,
          metadata,
        );
        const written = graphStore.completeGraphCommandState(
          currentStore,
          {
            schema: checkpointSchema,
            projectId: currentStore.projectId,
            configuration: input.configuration,
            settings: input.checkpointSettings,
            inventory,
            ...metadata,
            fingerprint,
            ...(reportedToolchain ? { toolchain: reportedToolchain } : {}),
          },
          () => noteGraphBefore(root, currentStore),
        );
        if (written) {
          removeGraphBefore(root, currentStore);
          // The stored text was encoded from the values just fingerprinted,
          // with no other code run in between: that is its check.
          const kept = graphStore.graphCommandState(currentStore);
          keepChecked(kept, currentStore.projectId, fingerprint);
          published = checkpointFrom(kept, currentStore.projectId);
        }
        if (written && sessionRun) {
          completeRun(sessionRun, fingerprint);
          saveKept(
            sessionRun.session,
            graphStore.publishedCompletionSequence(currentStore),
          );
        }
        return written;
      });
    else graphStore.invalidateGraphCommandState(currentStore);
    // Files changed while it ran: the graph is what it read, and it has no
    // completion. The next run takes them, from what this one keeps.
    if (whole && sessionRun)
      completeRun(sessionRun, null, graphStore.finishedState(currentStore));
    // Any other run without a completion keeps nothing (see IndexSession).
    if (sessionRun) abandonRun(sessionRun);
    options.progress?.({ phase: "complete", done: total, total });
    return {
      report,
      reportedToolchain,
      durationMs,
      inventory,
      metadata,
      stale,
      invalidatedRustKey,
      published,
    };
  } finally {
    // A run that failed or was aborted keeps nothing (no-op once complete).
    if (sessionRun) abandonRun(sessionRun);
  }
}
