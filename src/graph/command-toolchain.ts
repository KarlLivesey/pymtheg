// SPDX-License-Identifier: MIT
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { contentHash } from "./identity.js";
import type { Json } from "./types.js";
import type { CapturedPath } from "./command-snapshot.js";
import { installation, runHelper } from "./languages/go/toolchain.js";
import {
  cargoHomeFor as rustCargoHome,
  installation as rustInstallation,
  manifestPlan as rustManifestPlan,
  prepareRun as rustPrepareRun,
  routeKey as rustRouteKey,
  type RustProbe,
} from "./languages/rust/toolchain.js";
import {
  inputsFingerprint,
  type FurtherInputs,
} from "./languages/rust/toolchain-cache.js";
import { countedNow, keptList } from "./languages/rust/toolchain-list.js";
import { resolvedRustRouteKey } from "./languages/rust/toolchain-route.js";
import {
  combinedKey,
  rootManifests,
  rootRuns,
  rootWorkDir,
  underRoot,
  uninstalledTarget,
} from "./languages/rust/toolchain-roots.js";
import { verifyRustInputs } from "./languages/rust/toolchain-inputs.js";
import type { UnfinishedScript } from "./languages/rust/toolchain-script-gaps.js";
import type { SecondRunFacts } from "./languages/rust/toolchain-second-run.js";
import type { NestedState } from "./languages/rust/toolchain-nested.js";
import type { RustInputs } from "../shared/config.js";
import { matchesPattern } from "./registry.js";

/** One toolchain route's state for a command answer (W3-L2). */
export interface RootWithoutAnswers {
  root: string;
  reason: string;
  again?: true;
}

export interface ToolchainModuleState {
  /**
   * used: answers merged; partial: the toolchain ran but its index is
   * incomplete, so no answer is used (Rust); unavailable: source-only, with
   * the reason; stale: current source rows await an explicit Rust refresh;
   * not-indexed: no index with the setting yet.
   */
  state: "used" | "partial" | "unavailable" | "stale" | "not-indexed";
  reason?: string;
  /** Rust, stale: the route has not run for this snapshot yet; an index runs it. */
  pending?: true;
  /**
   * What the answers were computed from: the route's cache key, or
   * "unavailable:<reason>". A warm query recomputes it.
   */
  key?: string;
  /** Rust, unavailable: rust-analyzer crashed, and would on these inputs. */
  crashed?: true;
  go?: string;
  /** Rust: the rust-analyzer binary, and its own version line. */
  rustAnalyzer?: string;
  version?: string;
  rustc?: string;
  rustProbe?: RustProbe;
  /** The exact Rust cache metadata and SCIP bytes used by this completion. */
  cacheIdentity?: string;
  configuration?: string;
  cached?: boolean;
  packages?: { total: number; clean: number };
  universeClean?: boolean;
  errors?: string[];
  /** Rust: why the index is partial. */
  partial?: string[];
  /** Rust, no root manifest: the root manifests whose index gave no answers,
   * and why. `again`: the next `graph index` tries it, whatever has changed. */
  roots?: RootWithoutAnswers[];
  /**
   * Rust: build scripts that did not finish; answers in or through their
   * packages are withheld, the rest are used.
   */
  degraded?: string[];
  /** Rust: the build scripts among them that failed, and what each said. */
  unfinishedScripts?: UnfinishedScript[];
  /**
   * Rust: the second pass, over code the default configuration does not
   * compile: the files it leaves out whole, and whether the pass was used
   * or is pending (the next index makes it).
   */
  allFeatures?: {
    files: number;
    state: string;
    reason?: string;
    degraded?: string[];
    unfinishedScripts?: UnfinishedScript[];
  };
  /**
   * Rust, with the all-features pass off: how many skipped files only a
   * non-default feature compiles, how many links wait for a feature in these
   * and others, and the setting that answers them.
   */
  featureGated?: { files: number; links: number; setting: string };
  /** Rust: the packages below the root that its run does not hold. */
  nested?: NestedState;
  /** Rust: what the runs after the first one read, as it was then: the key is
   * the first one's (`furtherHold`). */
  further?: FurtherInputs[];
  /** Rust: what a second run, with every feature on, would need. */
  secondRun?: SecondRunFacts;
  /** Rust: what has no answers and why, for a person, on `index` and `status`. */
  gapNote?: string;
  /** Rust: that said for a person, on `index` and `status`. */
  secondRunNote?: string;
  /** Rust: it may start by itself now. */
  secondRunReady?: boolean;
  /** Rust: the same of the runs for packages below the root. */
  nestedNote?: string;
  nestedReady?: boolean;
  /** Rust: why no macro expansion could be read, so answers under attribute macros stay withheld. */
  expansionsUnavailable?: string;
  /**
   * C-109: the declared compiler inputs the route verified and used: each
   * Git link's path, commit, tree and content digest, the native digest and
   * the fingerprint the key includes.
   */
  inputs?: Json;
  /** Links the toolchain made definite (from unresolved, candidates or failed). */
  upgradedLinks?: number;
  /**
   * Rust (D17 clarified): the upgraded links by selection label. Level 2
   * counting only none-seen links is the route’s Level 2 less upgradedSeen.
   */
  upgradedSeen?: number;
  upgradedNoneSeen?: number;
  /** Source-only definite links the toolchain confirmed. */
  confirmedLinks?: number;
  /** Candidate sets (or unresolved dispatch) the toolchain verified. */
  /** Definite targets the source-only route had and the toolchain disagreed with. */
  disagreements?: number;
  /** Rust: answers a gate withheld, by gate. */
  withheld?: Record<string, number>;
  /** Rust: answers naming another crate, counted and never applied. */
  /** Library answers the join keyed (D24), before the analysis gates. */
  libraryAnswers?: number;
  /**
   * D24: library answers that passed the analysis gates and were offered to
   * the resolve phase, which applies them where source-only stays open (a
   * stored target with evidence `toolchain-declaring-path`).
   */
  libraryOffered?: number;
}
export interface ToolchainState {
  setting: Record<string, boolean | string>;
  go?: ToolchainModuleState;
  rust?: ToolchainModuleState;
}

const notesOf = (
  module: string,
  notes: readonly { module: string; note: Json }[] | undefined,
) =>
  (notes ?? [])
    .filter((item) => item.module === module)
    .map((item) => item.note as Record<string, unknown>);

function goState(
  notes: readonly { module: string; note: Json }[] | undefined,
): ToolchainModuleState {
  const own = notesOf("go", notes);
  const unavailable = own.find((note) => note.status === "unavailable");
  if (unavailable)
    return {
      state: "unavailable",
      reason: String(unavailable.reason),
      key: `unavailable:${String(unavailable.reason)}`,
    };
  const available = own.find((note) => note.status === "available");
  const merged = own.find((note) => note.status === "merged");
  if (!available)
    return { state: "unavailable", reason: "no toolchain report" };
  const decided = (merged?.decided ?? {}) as Record<string, number>;
  let upgraded = 0,
    confirmed = 0;
  for (const [key, count] of Object.entries(decided)) {
    const [upgrade, from] = key.split(":");
    if (upgrade === "definite" && from === "definite") confirmed += count;
    else if (upgrade === "definite") upgraded += count;
  }
  return {
    state: "used",
    key: String(available.key),
    go: String(available.go),
    version: String(available.version),
    configuration: String(available.configuration),
    cached: available.cached === true,
    packages: available.packages as { total: number; clean: number },
    universeClean: available.universeClean === true,
    errors: (available.errors as string[] | undefined) ?? [],
    upgradedLinks: upgraded,
    confirmedLinks: confirmed,
    disagreements: Array.isArray(merged?.disagreements)
      ? merged.disagreements.length
      : 0,
  };
}

function rustState(
  notes: readonly { module: string; note: Json }[] | undefined,
): ToolchainModuleState {
  const own = notesOf("rust", notes);
  const stale = own.find((note) => note.status === "stale");
  if (stale)
    return {
      state: "stale",
      reason: String(stale.reason),
      ...(stale.pending === true ? { pending: true } : {}),
    };
  const unavailable = own.find((note) => note.status === "unavailable");
  // A failure after the route's key was known records that key (fifth
  // review): an unchanged checkout is then current, not re-run per query.
  if (unavailable)
    return {
      state: "unavailable",
      reason: String(unavailable.reason),
      key:
        typeof unavailable.key === "string"
          ? unavailable.key
          : `unavailable:${String(unavailable.reason)}`,
      ...(unavailable.crashed === true ? { crashed: true } : {}),
    };
  const available = own.find((note) => note.status === "available");
  if (!available)
    return {
      state: "unavailable",
      reason: "no Rust files",
      key: "unavailable:no Rust files",
    };
  const partial = (available.partial as string[] | undefined) ?? [];
  const join = (available.join ?? {}) as Record<string, number>;
  const common: ToolchainModuleState = {
    state: partial.length ? "partial" : "used",
    key: String(available.key),
    rustAnalyzer: String(available.rustAnalyzer),
    version: String(available.version),
    rustc: String(available.rustc),
    ...(available.probe ? { rustProbe: available.probe as RustProbe } : {}),
    ...(typeof available.cacheIdentity === "string"
      ? { cacheIdentity: available.cacheIdentity }
      : {}),
    configuration: String(available.configuration),
    cached: available.cached === true,
    libraryAnswers: join["library"] ?? 0,
    ...(available.inputs ? { inputs: available.inputs as Json } : {}),
    ...(Array.isArray(available.roots)
      ? { roots: available.roots as RootWithoutAnswers[] }
      : {}),
    ...(available.featureGated && typeof available.featureGated === "object"
      ? {
          featureGated: available.featureGated as {
            files: number;
            links: number;
            setting: string;
          },
        }
      : {}),
    ...(available.secondRun ? { secondRun: available.secondRun } : {}),
    ...(available.nested ? { nested: available.nested as NestedState } : {}),
    ...(available.further
      ? { further: available.further as unknown as FurtherInputs[] }
      : {}),
    ...(available.allFeatures && typeof available.allFeatures === "object"
      ? {
          allFeatures: (({
            files,
            state,
            reason,
            degraded,
            unfinishedScripts,
          }) => ({
            files,
            state,
            ...(reason === undefined ? {} : { reason }),
            ...(degraded ? { degraded: degraded.slice(0, 20) } : {}),
            ...(unfinishedScripts ? { unfinishedScripts } : {}),
          }))(
            available.allFeatures as NonNullable<
              ToolchainModuleState["allFeatures"]
            >,
          ),
        }
      : {}),
    ...(Array.isArray(available.degraded)
      ? { degraded: (available.degraded as string[]).slice(0, 20) }
      : {}),
    ...(Array.isArray(available.unfinishedScripts)
      ? { unfinishedScripts: available.unfinishedScripts as UnfinishedScript[] }
      : {}),
    ...(typeof available.expansionsUnavailable === "string"
      ? { expansionsUnavailable: available.expansionsUnavailable }
      : {}),
  };
  if (partial.length)
    return {
      ...common,
      reason: `${partial[0]}${partial.length > 1 ? ` (and ${partial.length - 1} more)` : ""}`,
      partial: partial.slice(0, 20),
      upgradedLinks: 0,
      confirmedLinks: 0,
      disagreements: 0,
    };
  const merged = own.find((note) => note.status === "merged");
  const decided = (merged?.decided ?? {}) as Record<string, number>;
  const withheld: Record<string, number> = {};
  for (const [key, count] of Object.entries(decided))
    if (key.startsWith("withheld:")) withheld[key.slice(9)] = count;
  return {
    ...common,
    upgradedLinks:
      (decided["definite:unresolved"] ?? 0) +
      (decided["definite:candidates"] ?? 0),
    upgradedSeen: decided["label:seen"] ?? 0,
    upgradedNoneSeen: decided["label:none-seen"] ?? 0,
    confirmedLinks: decided["definite:definite"] ?? 0,
    disagreements: decided["kept:source-only-differs"] ?? 0,
    withheld,
    libraryOffered: decided["library:offered"] ?? 0,
  };
}

/**
 * Each enabled route's state, from the index report's toolchain notes. The
 * Rust upgrade and confirmation counts come from the stored links when they
 * are given (Sol review of 3d7fe37e, item 8): what was applied, not what
 * was offered and then withdrawn by the resolve phase.
 */
export function toolchainState(
  setting: Record<string, boolean | string>,
  notes: readonly { module: string; note: Json }[] | undefined,
  stored?: () => {
    upgradedSeen: number;
    upgradedNoneSeen: number;
    confirmed: number;
  },
): ToolchainState {
  const rust = setting.rust !== undefined ? rustState(notes) : undefined;
  if (rust?.state === "used" && stored) {
    const counts = stored();
    rust.upgradedLinks = counts.upgradedSeen + counts.upgradedNoneSeen;
    rust.upgradedSeen = counts.upgradedSeen;
    rust.upgradedNoneSeen = counts.upgradedNoneSeen;
    rust.confirmedLinks = counts.confirmed;
  }
  return {
    setting,
    ...(setting.go !== undefined ? { go: goState(notes) } : {}),
    ...(rust ? { rust } : {}),
  };
}

/**
 * The Go route's key for the project as it is now, computed as the Go
 * module's analysis would: the installation, then the helper's fingerprint
 * pass over the captured Go files (read from disk; their hashes must match
 * the inventory). With unchanged inputs that is one `go list` (the helper's
 * facts are reused); with changed inputs the helper runs and its facts are
 * kept for the index that follows. Null when it cannot be computed: the
 * caller then syncs. Never decides "unchanged" on its own.
 */
export async function goToolchainKey(
  root: string,
  setting: boolean | string,
  inventory: readonly CapturedPath[],
  workDir: string,
  signal?: AbortSignal,
  toolsDir?: string,
): Promise<string | null> {
  try {
    if (!inventory.some((file) => file.path === "go.mod" && file.context))
      return "unavailable:no go.mod at the project root";
    if (inventory.some((file) => file.path === "go.work" && file.context))
      return "unavailable:go.work workspaces are not supported yet";
    const dir = join(workDir, "go");
    const install = await installation(setting, process.env, dir, root, signal);
    if ("unavailable" in install) return `unavailable:${install.unavailable}`;
    const sources: { path: string; text: string; hash: string }[] = [];
    for (const file of inventory) {
      if (file.module !== "go" || !file.path.endsWith(".go")) continue;
      if (file.reason) return null;
      const bytes = await readFile(join(root, file.path));
      if (contentHash(bytes) !== file.hash) return null;
      sources.push({
        path: file.path,
        text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        hash: file.hash,
      });
    }
    const run = await runHelper(
      await realpath(root),
      install,
      sources,
      dir,
      signal,
      {},
      toolsDir ? join(toolsDir, "go") : dir,
    );
    return "unavailable" in run ? `unavailable:${run.unavailable}` : run.key;
  } catch (error) {
    signal?.throwIfAborted();
    void error;
    return null;
  }
}

/**
 * The Rust route's key for the project as it is now, computed as the Rust
 * module's analysis would, without running rust-analyzer. A partial or used
 * index keys the same way; an unavailable route keys by its reason. Null
 * when it cannot be computed: the caller then syncs.
 */
export async function rustToolchainKey(
  root: string,
  setting: boolean | string,
  inventory: readonly CapturedPath[],
  contextPatterns: readonly string[],
  workDir: string,
  signal?: AbortSignal,
  recordedProbe?: RustProbe,
  rustManifest?: string,
  rustInputs?: RustInputs,
  expectedCacheIdentity?: string,
  /** A group of roots run as one workspace (toolchain-roots.ts `rootRuns`). */
  group?: { covers: readonly string[]; manifest: string },
  /** The checkout, for a root of one with no root manifest (a run of
   * `rootRuns`). */
  checkout?: string,
): Promise<string | null> {
  try {
    const contexts: { path: string; text: string }[] = [];
    for (const file of inventory) {
      if (
        !file.context ||
        !contextPatterns.some((pattern) => matchesPattern(file.path, pattern))
      )
        continue;
      if (file.reason) return null;
      const bytes = await readFile(join(root, file.path), { signal });
      if (contentHash(bytes) !== file.hash) return null;
      contexts.push({
        path: file.path,
        text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      });
    }
    if (group) contexts.push({ path: "Cargo.toml", text: group.manifest });
    const inGroup = (path: string) =>
      !group || group.covers.some((dir) => path.startsWith(dir + "/"));
    if (!inventory.some((file) => file.module === "rust" && inGroup(file.path)))
      return "unavailable:no Rust files";
    // No root manifest: one key per run, combined per root as the route
    // combines them (toolchain-roots.ts).
    if (
      rustManifest === undefined &&
      !contexts.some((file) => file.path === "Cargo.toml")
    ) {
      const roots = rootManifests(contexts);
      if (roots.length) {
        const keys = new Map<string, string>();
        for (const run of rootRuns(contexts, roots)) {
          const key = await rustToolchainKey(
            "manifest" in run ? root : join(root, run.dir),
            setting,
            "manifest" in run ? inventory : underRoot(inventory, run.dir),
            contextPatterns,
            rootWorkDir(workDir, run.dir),
            signal,
            recordedProbe?.roots?.[run.dir],
            undefined,
            undefined,
            undefined,
            "manifest" in run
              ? { covers: run.covers, manifest: run.manifest }
              : undefined,
            root,
          );
          if (key === null) return null;
          for (const dir of run.covers) keys.set(dir, key);
        }
        return combinedKey(roots.map((dir) => [dir, keys.get(dir)!]));
      }
    }
    const real = await realpath(root);
    const plan = rustManifestPlan(real, contexts, rustManifest);
    if ("unavailable" in plan) return `unavailable:${plan.unavailable}`;
    const dir = join(workDir, "rust");
    const selected = plan.manifest
      ? rustPrepareRun(
          real,
          { cargoHome: rustCargoHome(process.env) },
          contexts,
          dir,
          plan.manifest,
        )
      : undefined;
    if (selected && "unavailable" in selected)
      return `unavailable:${selected.unavailable}`;
    const install = await rustInstallation(
      setting,
      process.env,
      dir,
      { root, checkout: checkout ?? root },
      signal,
      recordedProbe,
    );
    if ("unavailable" in install) return `unavailable:${install.unavailable}`;
    // A root of a checkout with no root manifest stops here as the route does.
    const missingTarget =
      checkout !== undefined && uninstalledTarget(contexts, install);
    if (missingTarget) return `unavailable:${missingTarget}`;
    const sources: { path: string; hash: string }[] = [];
    for (const file of inventory) {
      if (
        file.module !== "rust" ||
        !file.path.endsWith(".rs") ||
        !inGroup(file.path)
      )
        continue;
      if (file.reason) return null;
      sources.push({ path: file.path, hash: file.hash });
    }
    // The run's own cheap checks (a rust-project.json, the build target).
    const cheap = selected ?? rustPrepareRun(real, install, contexts, dir);
    if ("unavailable" in cheap) return `unavailable:${cheap.unavailable}`;
    // C-109: the declared inputs, verified as the route verifies them.
    let prepared = cheap;
    if (rustInputs) {
      const verified = await verifyRustInputs(
        real,
        rustInputs,
        install.base.PATH ?? "",
        signal,
      );
      if ("unavailable" in verified)
        return `unavailable:declared compiler inputs: ${verified.unavailable}`;
      prepared = { ...cheap, inputs: verified };
    }
    // With the fingerprint of the inputs the recorded run resolved (Sol
    // review of 3d7fe37e, item 3), as the run reports it.
    const { key } = await rustRouteKey(
      install,
      sources,
      contexts,
      await countedNow(
        real,
        dir,
        sources,
        contexts,
        await keptList(dir),
        signal,
      ),
      prepared,
      signal,
    );
    return await resolvedRustRouteKey(
      real,
      dir,
      key,
      signal,
      expectedCacheIdentity,
      install.user,
    );
  } catch (error) {
    signal?.throwIfAborted();
    void error;
    return null;
  }
}

/** Whether what the runs after the first one read is as it was. */
export async function furtherHold(
  { further = [] }: ToolchainModuleState,
  setting: boolean | string,
  checkout: string,
  workDir: string,
  signal: AbortSignal,
): Promise<boolean> {
  for (const { root, inputs, fingerprint, probe } of further) {
    const now = inputsFingerprint(inputs, process.env);
    if (now !== fingerprint) return false;
    if (!probe) continue;
    const install = await rustInstallation(
      setting,
      process.env,
      join(workDir, "rust"),
      { root, checkout },
      signal,
      probe as unknown as RustProbe,
    );
    if ("unavailable" in install) return false;
  }
  return true;
}

/** What a person is told of links that Rust's toolchain gave no answers for. */
export function rustGaps(rust: ToolchainModuleState): string | undefined {
  if (rust.state === "unavailable")
    return `Rust links are from the source only: ${rust.reason}`;
  const roots = rust.roots ?? [];
  if (rust.state !== "used" || !roots.length) return undefined;
  const shown = roots.slice(0, 3).map((each) => `${each.root}: ${each.reason}`);
  const more = roots.length - shown.length;
  return `${roots.length} ${roots.length === 1 ? "folder has" : "folders have"} Rust links from the source only. ${shown.join(". ")}${more > 0 ? ` (and ${more} more)` : ""}`;
}
