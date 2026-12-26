// SPDX-License-Identifier: MIT
// Whether the stored graph is current: stale captured files, a verified
// completion for an explicit index, and the toolchain routes' keys.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkpointFrom,
  type CommandCheckpoint,
  type CommandMetadata,
} from "./command-checkpoint.js";
import {
  changedFiles,
  type CapturedPath,
  type InventoryListing,
  type StaleFile,
} from "./command-snapshot.js";
import {
  furtherHold,
  goToolchainKey,
  rustToolchainKey,
  type ToolchainModuleState,
} from "./command-toolchain.js";
import type { GraphRequest } from "./commands.js";
import type { CommandSettings } from "./commands-settings.js";
import {
  checkDependencyInputs,
  verifiedOnlyByModule,
} from "./dependency-inputs.js";
import { ownsContext } from "./indexer-common.js";
import { fetchesRustDependencies } from "./index-options.js";
import type { DependencyAnswer } from "../shared/config.js";
import { contentHash } from "./identity.js";
import type { LanguageRegistry } from "./registry.js";
import { takenByName, type SourceFilter } from "./source-filter.js";
import { rustRouteWaits } from "./rust-route-waits.js";
import type { SqliteGraphStore } from "./store.js";
import { stageSync } from "./work.js";
import * as graphStore from "./store.js";

/** Collect arrivals from the same filtered walk as the sources. Never open
 * a missing candidate directly: it may be left out or behind a symlink. */
export function contextListing(metadata: CommandMetadata, full = false) {
  const missing = new Set<string>();
  for (const file of metadata.contexts)
    for (const path of file.missingContexts ?? []) missing.add(path);
  const listing: InventoryListing = {
    discovered: 0,
    unclaimed: [],
    ignoredSymlinks: [],
    ...(!full && { only: missing }),
  };
  return {
    listing,
    collect: full || missing.size ? listing : undefined,
    arrivals: () => listing.unclaimed.filter((path) => missing.has(path)),
  };
}

/**
 * The captured files that differ from the stored ones. An installed input
 * whose bytes are unchanged but whose stamp moved (a hard link, a
 * permission change) is no change, but the index records the new stamp as
 * a cold index would (C-22), so it is not verified: `restamped`.
 */
export function staleFilesOf(
  root: string,
  inventory: CapturedPath[],
  metadata: CommandMetadata,
  registry: LanguageRegistry,
  arrivals: string[],
  filter: SourceFilter,
): { stale: StaleFile[]; restamped: boolean } {
  const inputs = checkDependencyInputs(root, metadata.contexts);
  // A followed context file (a config another names) matches no pattern:
  // compare its bytes now with the captured ones. Previously absent files
  // are reported separately by the walk.
  const followed = metadata.contexts.flatMap(({ path, hash, followedBy }) => {
    if (!followedBy) return [];
    let now = "";
    try {
      now = contentHash(readFileSync(join(root, path)));
    } catch {
      // Unreadable now, as a failed capture is: its hash is "".
    }
    return now === hash ? [] : [{ path, change: "context" as const }];
  });
  return {
    stale: [
      ...changedFiles(inventory, metadata, registry),
      ...inputs.changed.map((path) => ({
        path,
        change: "context" as const,
      })),
      ...followed,
      ...arrivals.map((path) => ({ path, change: "context" as const })),
      // Recorded as ignored, and Git ignores it no more.
      ...metadata.contexts
        .filter(({ path, ignored }) => ignored && !takenByName(filter, path))
        .map(({ path }) => ({ path, change: "context" as const })),
    ],
    restamped: inputs.restamped,
  };
}

/** What a toolchain route's key is computed from. */
export interface RouteInputs {
  root: string;
  registry: LanguageRegistry;
  inventory: CapturedPath[];
  settings: CommandSettings;
  /** D22: outside the checkout (the user's cache folder), never in it. */
  toolchainDirectory: string;
  /** Tools built from Pymtheg's own source, shared by every project. */
  toolsDirectory: string;
  signal: AbortSignal;
  /** A toolchain runs outside this process, between checkpoints. */
  toolchainCall: <T>(call: () => Promise<T>) => Promise<T>;
}

/** The inventory cannot see a package cache changing outside the checkout.
 * Ask each owner before the final snapshot checks the same fingerprint. */
async function derivedInputsCurrent(
  reader: SqliteGraphStore,
  { root, registry, settings }: RouteInputs,
  contexts: CommandMetadata["contexts"],
  rustAnswer: DependencyAnswer | undefined,
): Promise<boolean> {
  for (const module of registry.modules) {
    const recorded = contexts.filter(
      (file) => file.dependency?.module === module.id,
    );
    if (!verifiedOnlyByModule(recorded)) continue;
    if (!module.derivedInputsCurrent) return false;
    const paths = contexts
      .filter((file) => !file.dependency && ownsContext(module, file))
      .map((file) => file.path);
    const contextFiles = graphStore.selectedContexts(reader, paths);
    if (contextFiles.length !== paths.length) return false;
    try {
      const holds = await module.derivedInputsCurrent({
        root,
        recorded,
        contextFiles,
        fetchDependencies: fetchesRustDependencies(
          rustAnswer,
          settings.dependencies?.rust,
        ),
        explicitIndex: {
          toolchain: settings.toolchains[module.id] !== undefined,
        },
      });
      if (holds !== true) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Whether a Rust route came to its end and has nothing to run again: then what
 * it gave stands while its key is the recorded one, and so does that it gave
 * nothing where rust-analyzer crashed. */
export const rustSettled = (rust: ToolchainModuleState | undefined): boolean =>
  (rust?.state === "used" &&
    !rust.roots?.some(({ again }) => again) &&
    !!rust.key &&
    !!rust.rustProbe &&
    !!rust.cacheIdentity &&
    (rust.allFeatures?.state ?? "used") === "used") ||
  (rust?.state === "unavailable" && !!rust.crashed && !!rust.key);

/** The Rust route's key as it is now, in the place of the recorded one; null
 * where a further run read something that has changed. */
export const rustKeyNow = async (
  {
    root,
    registry,
    inventory,
    settings,
    toolchainDirectory,
    signal,
  }: Omit<RouteInputs, "toolsDirectory" | "toolchainCall">,
  recorded: ToolchainModuleState,
  /** Whether the kept run has to be the very one that was used. */
  exact = true,
): Promise<string | null> =>
  (await furtherHold(
    recorded,
    settings.toolchains.rust!,
    root,
    toolchainDirectory,
    signal,
  ))
    ? rustToolchainKey(
        root,
        settings.toolchains.rust!,
        inventory,
        registry.modules.find((module) => module.id === "rust")?.contextFiles ??
          [],
        toolchainDirectory,
        signal,
        recorded.state === "used" ? recorded.rustProbe : undefined,
        settings.rustManifest,
        settings.rustInputs,
        exact && recorded.state === "used" ? recorded.cacheIdentity : undefined,
      )
    : null;

/** A concurrent writer can advance the revision as soon as verification ends. */
export interface VerifiedCompletion {
  checkpoint: CommandCheckpoint;
  revision: number;
}

/**
 * The completion and the analysis completion are read again in one
 * snapshot, which supplies the answer. The analysis completion names
 * each incremental module that owns a stored file, as an index run
 * records it (C-27). With a toolchain route on, each route's key is
 * computed as `routesCurrent` computes it and must equal the recorded one.
 */
export async function verifiedCompletion(
  reader: SqliteGraphStore,
  route: RouteInputs,
  contexts: CommandMetadata["contexts"],
  request: Pick<
    GraphRequest,
    "dependencyAnswers" | "rustSourceFirst" | "rustSecondRun"
  >,
  currentFingerprint: () => string,
): Promise<VerifiedCompletion | null> {
  const { root, registry, inventory, settings, signal } = route;
  const answers = request.dependencyAnswers;
  if (
    verifiedOnlyByModule(contexts) &&
    !(await derivedInputsCurrent(reader, route, contexts, answers?.rust))
  )
    return null;
  const verifyCompletion = () => {
    const snapshot = stageSync("command.checkpointRead", () =>
      graphStore.verifiedCommandState(reader),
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
      ? { checkpoint: state, revision: snapshot.revision }
      : null;
  };
  const verified = verifyCompletion();
  const { toolchains } = settings;
  if (
    !verified ||
    (toolchains.go === undefined && toolchains.rust === undefined)
  )
    return verified;
  // Each enabled route's key as it is now, against the recorded one. A Rust
  // index that is stale, partial, or failed after its key was known runs
  // again; so does one used without its probe and cache identity, and one
  // whose second pass waits or failed.
  const { go, rust } = verified.checkpoint.toolchain ?? {};
  // A source-first index leaves the Rust route to the index after it: when
  // only that waits, its source answers stand, unless something was
  // downloaded since.
  const rustLater =
    request.rustSourceFirst === true &&
    rustRouteWaits(rust) &&
    Object.values(answers ?? {}).every((answer) => answer === "no");
  if (toolchains.go !== undefined && !go?.key) return null;
  if (request.rustSecondRun === true && !rust?.allFeatures) return null;
  if (
    typeof request.rustSecondRun === "string" &&
    (rust?.nested?.waiting.length ||
      rust?.nested?.failed.some(({ had }) => had !== undefined))
  )
    return null;
  if (
    toolchains.rust !== undefined &&
    !rustLater &&
    !(
      rustSettled(rust) ||
      (rust?.state === "unavailable" && rust.key?.startsWith("unavailable:"))
    )
  )
    return null;
  if (
    toolchains.go !== undefined &&
    (await route.toolchainCall(() =>
      goToolchainKey(
        root,
        toolchains.go!,
        inventory,
        route.toolchainDirectory,
        signal,
        route.toolsDirectory,
      ),
    )) !== go!.key
  )
    return null;
  if (
    toolchains.rust !== undefined &&
    !rustLater &&
    (await route.toolchainCall(() => rustKeyNow(route, rust!))) !== rust!.key
  )
    return null;
  // Another command may have replaced the completion while the keys were
  // being computed.
  const after = verifyCompletion();
  return after &&
    JSON.stringify(after.checkpoint.toolchain ?? null) ===
      JSON.stringify(verified.checkpoint.toolchain ?? null)
    ? after
    : null;
}

/**
 * The toolchain's inputs (Go version, go.sum, local replace targets, Go
 * files the index does not capture) are outside the inventory: a query
 * that would otherwise be answered unchanged recomputes the Go route's
 * key (its fingerprint pass) and syncs unless it equals the recorded one.
 * Each enabled route's key is computed as its analysis would (C-43: Rust
 * without running rust-analyzer), against the recorded one. A recorded
 * Rust key found invalid is returned so its rows are withheld.
 */
export async function routesCurrent(
  route: RouteInputs,
  recorded: CommandCheckpoint["toolchain"],
): Promise<{ current: boolean; invalidatedRustKey: string | undefined }> {
  const { root, inventory, settings, signal } = route;
  const { toolchains } = settings;
  let invalidatedRustKey: string | undefined;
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
      (await route.toolchainCall(() =>
        id === "go"
          ? goToolchainKey(
              root,
              setting,
              inventory,
              route.toolchainDirectory,
              signal,
              route.toolsDirectory,
            )
          : rustKeyNow(route, recorded!.rust!, false),
      )) === key;
    if (!current && id === "rust" && recorded?.rust?.state === "used")
      invalidatedRustKey = key;
    return current;
  };
  const current = (await routeCurrent("go")) && (await routeCurrent("rust"));
  return { current, invalidatedRustKey };
}
