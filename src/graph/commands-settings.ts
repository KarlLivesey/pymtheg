// SPDX-License-Identifier: MIT
// The graph command's settings: trust, the opt-in toolchain routes that apply
// to the captured source, and the settings a completion is recorded under.
import { existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { loadConfig } from "../project/config.js";
import { cacheInsideCheckout, readLocalTrust } from "../project/local-trust.js";
import {
  type Checkout,
  toolInsideCheckout,
} from "../project/repository-programs.js";
import {
  committedToolPaths,
  type GraphConfig,
  graphToolchains,
  localRustInputs,
  type RustInputs,
  trustState,
  type TrustState,
} from "../shared/config.js";
import { storagePath } from "../storage/local.js";
import type { CapturedPath } from "./command-snapshot.js";
import { contentHash } from "./identity.js";
import { fetchesRustDependencies } from "./index-options.js";
import {
  alwaysExcluded,
  loadSourceFilter,
  mayBeNamed,
  namedContexts,
  nameOnly,
  type SourceFilter,
} from "./source-filter.js";
import * as graphStore from "./store.js";
import { openSqliteGraphStore, type SqliteGraphStore } from "./store.js";

export interface CommandSettings {
  toolchains: Record<string, boolean | string>;
  rustManifest: string | undefined;
  /** `graph.rustAllFeatures`: the all-features pass; absent is no answer. */
  rustAllFeatures: boolean | undefined;
  /** C-109: this machine's declared Rust compiler inputs. */
  rustInputs: RustInputs | undefined;
  /** The digest of the settings file that named the Rust manifest. */
  rustSettingsHash: string | null;
  settingsError: string | null;
  /** Remembered download answers (graph.dependencies). */
  dependencies: GraphConfig["dependencies"];
  /**
   * D22: the trust that applies on this machine, reported for an
   * initialised project. Only the local answer can turn routes on.
   */
  trust: TrustState | undefined;
  effectiveTrust: TrustState;
  ignoredPaths: string[];
  insidePaths: string[];
  hardLinked: string[];
  cacheInside: boolean;
}

/** The checkout at `root`, and whether this machine trusts it: not when
 * nothing is answered or the settings cannot be read. */
export async function checkoutOf(root: string): Promise<Checkout> {
  try {
    const { config } = await loadConfig(root);
    const local = await readLocalTrust(root);
    return { root, trusted: trustState(config, local) === "trusted" };
  } catch {
    return { root, trusted: false };
  }
}

/**
 * The opt-in toolchain route (W3-L2). No settings file is off; an
 * unreadable one is off too, with a warning.
 */
export async function loadCommandSettings(
  root: string,
  inventory: readonly CapturedPath[],
): Promise<CommandSettings> {
  let toolchains: Record<string, boolean | string> = {};
  let rustManifest: string | undefined;
  let rustAllFeatures: boolean | undefined;
  let rustInputs: RustInputs | undefined;
  let rustSettingsHash: string | null = null;
  let settingsError: string | null = null;
  let dependencies: GraphConfig["dependencies"];
  let trust: TrustState | undefined;
  let effectiveTrust: TrustState = "unanswered";
  let ignoredPaths: string[] = [];
  const insidePaths: string[] = [];
  const hardLinked: string[] = [];
  let cacheInside = false;
  try {
    const { config, hash } = await loadConfig(root);
    const local = await readLocalTrust(root);
    dependencies = config.graph?.dependencies;
    effectiveTrust = trustState(config, local);
    toolchains = graphToolchains(config, local);
    rustInputs = localRustInputs(config, local);
    rustAllFeatures = config.graph?.rustAllFeatures;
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
    if (Object.keys(toolchains).length && cacheInsideCheckout(root)) {
      toolchains = {};
      cacheInside = true;
    }
    for (const [key, setting] of Object.entries(toolchains)) {
      if (typeof setting !== "string") continue;
      if (toolInsideCheckout(setting, root)) {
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
    // D22: the trust that applies, reported whether or not the project was
    // ever initialised (a project never set up has no answer either).
    trust = effectiveTrust;
  } catch (error) {
    settingsError = error instanceof Error ? error.message : String(error);
  }
  return {
    toolchains,
    rustManifest,
    rustAllFeatures,
    rustInputs,
    rustSettingsHash,
    settingsError,
    dependencies,
    trust,
    effectiveTrust,
    ignoredPaths,
    insidePaths,
    hardLinked,
    cacheInside,
  };
}

/** Whether the settings file that named the Rust manifest is unchanged. */
export function rustSettingsMatch(
  root: string,
  rustSettingsHash: string | null,
): boolean {
  if (rustSettingsHash === null) return true;
  try {
    return (
      contentHash(readFileSync(storagePath(root, "settings"))) ===
      rustSettingsHash
    );
  } catch {
    return false;
  }
}

/**
 * The files the graph reads: Git's ignore rules and `graph.exclude`. An
 * unreadable settings file adds no patterns; loadCommandSettings reports it.
 */
export async function projectSourceFilter(root: string): Promise<SourceFilter> {
  const exclude = await loadConfig(root).then(
    ({ config }) => config.graph?.exclude ?? [],
    () => [],
  );
  return loadSourceFilter(root, exclude);
}

/** The filter a watched tree is taken by: with the files that the project's
 * configs name, as the index recorded them (`namedContexts`). */
export async function watchedSourceFilter(root: string): Promise<SourceFilter> {
  const filter = await projectSourceFilter(root);
  const names = storedNames(root);
  nameOnly(filter, names);
  filter.loadedFor = asText(names);
  return filter;
}
/** Whether the index has recorded other names since a watch's filter was
 * loaded. Both sides are what it recorded, whatever the filter took of it: so
 * one set has the tree watched anew once, by whatever way that comes about. */
export const namesMoved = (root: string, filter: SourceFilter): boolean =>
  asText(storedNames(root)) !== filter.loadedFor;
const asText = (names: readonly string[]) =>
  [...mayBeNamed(names)].sort().join("\0");
function storedNames(root: string): string[] {
  const path = storagePath(root, "graph");
  if (!existsSync(path)) return [];
  let store: SqliteGraphStore | undefined;
  try {
    store = openSqliteGraphStore(path, undefined, { readOnly: true });
    return namedContexts(graphStore.namingContexts(store));
  } catch {
    // Being made, or of another version: the next index records them.
    return [];
  } finally {
    if (store) graphStore.close(store);
  }
}

/**
 * The recorded settings a stored analysis rests on, as one comparable text:
 * all of them but `trust`. Trust reaches an analysis only through the
 * toolchain routes it allows, which are compared themselves, so a trust
 * answer that turns no route on or off keeps every module's stored
 * analysis (the completion is still recorded under the new answer).
 */
export function analysisSettingsKey(settings: unknown): string {
  return JSON.stringify(
    settings && typeof settings === "object"
      ? { ...settings, trust: undefined }
      : settings,
  );
}

/** The settings a completion is recorded under (part of its fingerprint). */
export function checkpointSettings(settings: CommandSettings) {
  const { toolchains, rustManifest, rustAllFeatures, rustInputs } = settings;
  const toolchainOn = Object.keys(toolchains).length > 0;
  return {
    excludes: alwaysExcluded,
    // Trust is a session/checkpoint boundary even with no active routes.
    // Persist only the effective enum, never the local answer's details.
    trust: settings.effectiveTrust,
    toolchains: toolchainOn ? toolchains : "disabled",
    // The remembered download answer the index's fetch policy falls back to
    // (index-options.ts); a run's own answer is not settings data.
    fetchDependencies: fetchesRustDependencies(
      undefined,
      settings.dependencies?.rust,
    ),
    ...(rustManifest === undefined ? {} : { rustManifest }),
    ...(rustAllFeatures && toolchains.rust !== undefined
      ? { rustAllFeatures }
      : {}),
    // C-109: only the declaration's digest; its proof is in the route key.
    ...(rustInputs && toolchains.rust !== undefined
      ? { rustInputs: contentHash(Buffer.from(JSON.stringify(rustInputs))) }
      : {}),
  };
}
