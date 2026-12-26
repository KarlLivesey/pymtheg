// SPDX-License-Identifier: MIT
/**
 * C-43: the opt-in Rust toolchain route. Locate the user's rust-analyzer,
 * cargo and rustc, build the scripts and macros of a copy of the project once
 * (toolchain-build.ts), run `rust-analyzer scip` on it and keep the index
 * keyed by every input that determines it. Only for a project that
 * opted in (`graph.trust: "trusted"` or `graph.toolchain.rust`): running
 * rust-analyzer runs the project's build scripts and proc macros, as building
 * it would.
 *
 * Policy (decisions D17, D21, D22):
 * - offline (CARGO_NET_OFFLINE), never a download;
 * - one configuration: the host target, default features, all targets,
 *   cfg(test) on, build scripts and proc macros on; the rustup toolchain
 *   pinned to the one rustc answers with outside the project, so a
 *   rust-toolchain file in the project cannot pick or install another;
 * - the project is never written: rust-analyzer runs in a copy of the
 *   project (the snapshot's Rust files written over it), with a throwaway
 *   target directory and a crate-cache overlay per run, outside the project,
 *   removed afterwards;
 * - a closed environment, a bounded run and bounded output, cancellable
 *   through the index's signal (the process group is killed).
 * No sandbox.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  mkdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  sep,
} from "node:path";
import { hashParts } from "../../../shared/identity.js";
import type { ScipDocument } from "./scip.js";
import { applyRustInputs, nativeUnchanged } from "./toolchain-inputs.js";
import { analyzerDocuments, analyzerIndex } from "./toolchain-analyzer.js";
import {
  ANALYZER_CONFIG,
  type RustInstallation,
  type Unavailable,
} from "./toolchain-install.js";
import { crateCacheState, lockPath, type routeKey } from "./toolchain-key.js";
import {
  confinedFile,
  directCargoConfigKey,
  hasAnalyzerProject,
} from "./toolchain-prepare.js";
import {
  ALL_FEATURES,
  inputsFingerprint,
  registryState,
  readAnalyzerCache,
  writeAnalyzerCache,
  type FurtherInputs,
  type ResolvedInputs,
  type RunControls,
} from "./toolchain-cache.js";
import { keepCrash, keptCrash } from "./toolchain-crash.js";
import {
  crateCacheOverlay,
  removeCargoConfig,
  linkPathDependencies,
  removeRun,
} from "./toolchain-run-folder.js";
import { lockRun } from "../../../storage/process-lock.js";
import type { CargoFacts } from "./toolchain-cargo.js";
import {
  buildScriptInputs,
  cargoBuildTarget,
  cargoRunFacts,
  checkSelectedBinary,
} from "./toolchain-cargo-run.js";
import { builtProject } from "./toolchain-build.js";
import type { ConditionalSource } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import {
  recordedExpansions,
  recordingSysroot,
  type Expansions,
} from "./toolchain-expansions.js";
import { metadataOnlyMacros } from "./toolchain-macros.js";
import {
  everyFeatureRefused,
  hasOtherFeatures,
  type SecondRunFacts,
} from "./toolchain-second-run.js";
import { copyCounted, stillCounted } from "./toolchain-counted-files.js";
import { copyState } from "./toolchain-nested-key.js";
import { foldersApart, type ScriptGap } from "./toolchain-script-gaps.js";
import { heldBack, runWatch } from "./toolchain-memory.js";
import { cleanKeptMessages } from "../../kept-messages.js";
import { shortened, toolMessage } from "../../tool-message.js";
import { whyUnfinished } from "./toolchain-script-messages.js";
import { lacksVariables } from "./toolchain-script-variables.js";

export {
  ANALYZER_CONFIG,
  cargoHomeFor,
  installation,
  type RustInstallation,
  type RustProbe,
  type Unavailable,
} from "./toolchain-install.js";
export { ROUTE_VERSION, routeKey } from "./toolchain-key.js";
export {
  manifestPlan,
  pathDependencies,
  prepareRun,
  tomlString,
  type PreparedRun,
} from "./toolchain-prepare.js";
export {
  inputsFingerprint,
  resolvedKey,
  type ResolvedInputs,
  type RunControls,
} from "./toolchain-cache.js";
export { removeRun, sweepStaleRuns } from "./toolchain-run-folder.js";
export {
  expectedUnits,
  treePackages,
  type CargoFacts,
} from "./toolchain-cargo.js";
export { procMacroFailures } from "./toolchain-macros.js";

/** rust-analyzer's own output (progress and duplicate-symbol reports). */
const OUTPUT_LIMIT = 256 * 1024 * 1024;

export interface AnalyzerRun {
  scip: Uint8Array;
  /** The index, decoded (sixth review D: only a readable index is cached). */
  documents: ScipDocument[];
  /** Why the index is partial; empty when it is complete. */
  partial: string[];
  /**
   * Files whose answers are withheld (a proc macro failed there, or the file
   * depends on a package whose build script did not finish), with why.
   */
  withheld: Record<string, string>;
  /** Packages whose build script did not finish (toolchain-script-gaps). */
  scriptGaps: ScriptGap[];
  /** The names each attribute macro's expansion kept (toolchain-expansions). */
  expansions: Expansions;
  /** How Cargo builds each package, when the run built them itself. */
  builds?: PackageBuilds[];
  /** What a second run would need (toolchain-second-run.ts). */
  secondRun?: SecondRunFacts;
  /** The build target the run used: the host, or `[build] target`. */
  target: string;
  /**
   * The cfg flags the Cargo configuration's rustflags add, as Cargo applies
   * them (`cargo rustc --print cfg` with and without the rustflags).
   */
  cfgFlags: string[];
  facts: CargoFacts;
  /** Read from the rebuildable folder, not run (inputs unchanged). */
  cached: boolean;
  /** Digest of the exact metadata and SCIP bytes used by a cached result. */
  cacheIdentity?: string;
  key: string;
  /** What it read, to be kept with the graph if it is not the first. */
  further?: FurtherInputs;
  /** An observation only. */
  elapsedMs: number;
  /** The same of the run whose index was read. */
  analyzerMs?: number;
  /** Observations only: each step of a fresh run, in milliseconds. */
  stages?: Record<string, number>;
}

/** Files that a run's build scripts read and it did not have. */
interface Declared {
  declared: string[];
}
/** As many build scripts fail as in the run it was to better. */
interface NoBetter {
  noBetter: true;
}

/**
 * rust-analyzer's SCIP index of this snapshot, from the cache or a fresh run.
 * One that someone waits for is stopped before the machine's memory is gone.
 */
export async function runAnalyzer(
  ...args: Parameters<typeof analyzerRun>
): Promise<
  AnalyzerRun | Unavailable | { pending: true } | Declared | NoBetter
> {
  const [, , , , workDir, , signal, controls] = args;
  if (controls?.inBackground) return analyzerRun(...args);
  const watch = runWatch(workDir);
  args[7] = { ...controls, watch };
  let run: Awaited<ReturnType<typeof analyzerRun>> | undefined;
  let failure: unknown;
  try {
    run = await analyzerRun(...args);
  } catch (error) {
    failure = error;
  }
  const short = watch.end(run === undefined || !("scip" in run));
  if (short && !signal?.aborted) return short;
  if (run) return run;
  throw failure;
}

async function analyzerRun(
  root: string,
  install: RustInstallation,
  sources: readonly (ConditionalSource & { hash: string })[],
  contexts: readonly { path: string; text?: string | undefined }[],
  workDir: string,
  /** Key and cache state captured together by routeKey. */
  route: Awaited<ReturnType<typeof routeKey>>,
  signal?: AbortSignal,
  controls: RunControls = {},
  /** Report the verified cache inputs before a miss starts a fresh run. */
  noteKey?: (key: string) => void,
  /** With a previous key, this call can only load matching verified bytes. */
  expectedKey?: string,
  /** Source first, or a query's sync: a miss starts no run and answers `pending`. */
  cacheOnly = false,
): Promise<
  AnalyzerRun | Unavailable | { pending: true } | Declared | NoBetter
> {
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  await cleanKeptMessages(workDir);
  const {
    key,
    crateCache,
    counted,
    manifest,
    outside,
    macroConfigs,
    inputs: declared,
  } = route;
  const configChanged = {
    unavailable: "Cargo config changed during the selected Rust toolchain run",
  };
  const originalConfigs = () =>
    manifest &&
    directCargoConfigKey(root, manifest, workDir, install.cargoHome);
  const config = controls.noDefaultFeatures
    ? {
        ...ANALYZER_CONFIG,
        cargo: { ...ANALYZER_CONFIG.cargo, noDefaultFeatures: true },
      }
    : controls.allFeatures
      ? {
          ...ANALYZER_CONFIG,
          cargo: { ...ANALYZER_CONFIG.cargo, features: "all" },
        }
      : manifest
        ? {
            ...ANALYZER_CONFIG,
            cargo: { ...ANALYZER_CONFIG.cargo, target: install.host },
          }
        : ANALYZER_CONFIG;
  const pass = `${controls.noDefaultFeatures ? "-nodefault" : ""}${controls.allFeatures ? ALL_FEATURES : ""}`;
  const stem = join(workDir, `scip-${key.slice(0, 32)}${pass}`);
  const entry = await readAnalyzerCache(stem, true, signal, controls);
  if (!entry) noteKey?.(key);
  if (entry) {
    try {
      const { record, scip } = entry;
      // Sol review of 3d7fe37e, item 3: a source Cargo resolved outside the
      // checkout, or a build script's declared input, that changed since
      // makes the cached index stale: run again.
      const now = record.inputs
        ? inputsFingerprint(record.inputs, install.user)
        : undefined;
      const current = now === undefined ? key : hashParts(key, now);
      noteKey?.(current);
      signal?.throwIfAborted();
      if (
        record.target &&
        (expectedKey === undefined || current === expectedKey) &&
        (now === undefined || now === record.inputsFingerprint)
      ) {
        if (
          controls.scriptsSince !== undefined &&
          (record.scriptGaps?.length ||
            lacksVariables(record.inputs?.variables ?? {}, install.user)) &&
          (await stat(`${stem}.json`)).mtimeMs < controls.scriptsSince
        )
          throw Error("its build scripts are to run again");
        // An entry from before inactive ranges were kept is a miss.
        if (!record.inactive) throw Error("no inactive ranges");
        if (controls.joined && record.builds?.some(({ asks }) => !asks))
          throw Error("a record too old to join the second pass to");
        const documents = analyzerDocuments(
          scip!,
          record.facts,
          manifest,
          record.inactive,
        );
        if (manifest && (!documents.length || record.target !== install.host))
          throw Error("cached SCIP has no verified selected Rust target");
        if (manifest && originalConfigs() !== outside) return configChanged;
        return {
          scip: scip!,
          documents,
          partial: record.partial,
          withheld: record.withheld ?? {},
          scriptGaps: record.scriptGaps ?? [],
          expansions: record.expansions ?? { files: {} },
          ...(record.builds ? { builds: record.builds } : {}),
          ...(record.secondRun ? { secondRun: record.secondRun } : {}),
          target: record.target,
          cfgFlags: record.cfgFlags ?? [],
          facts: record.facts,
          cached: true,
          cacheIdentity: entry.identity,
          key: current,
          ...(record.inputs && record.inputsFingerprint
            ? {
                further: {
                  root,
                  inputs: record.inputs,
                  fingerprint: record.inputsFingerprint,
                },
              }
            : {}),
          elapsedMs: 0,
          ...(record.analyzerMs === undefined
            ? {}
            : { analyzerMs: record.analyzerMs }),
        };
      }
    } catch {
      signal?.throwIfAborted();
      // Corrupt entries are misses; never remove a competing writer's files.
    }
  }
  if (expectedKey !== undefined)
    return {
      unavailable:
        "Rust toolchain inputs changed or the cached index is no longer reusable",
    };
  const crash = keptCrash(workDir, pass, key, controls.scriptsSince);
  if (crash !== undefined) return { unavailable: crash, crashed: true };
  if (cacheOnly) return { pending: true };
  const short = controls.automatic && heldBack(workDir);
  if (short) return { unavailable: short };
  const id = randomUUID();
  // rust-analyzer reports diagnostics under the physical working directory.
  // Match those paths even when the cache is reached through a symlink.
  // One below the checkout's root shares the root's folder too: what the
  // root's crates need is built there already.
  const { nested } = controls;
  const runs = await realpath(nested?.runs ?? workDir);
  // The runs of one checkout and toolchain share a warm folder, whatever
  // features they have on (most of what they build is the same): its Cargo home (the crate sources Cargo unpacks) and its target
  // folder (build scripts, proc macros, dependencies) are kept, so Cargo's
  // own fingerprints decide what to build again, as in a developer's next
  // `cargo check`. The project is copied afresh for every run. A run that
  // finds the folder in use takes a folder of its own, as every run did.
  const warm = join(
    runs,
    `warm-${hashParts(
      nested?.checkout ?? root,
      install.analyzer,
      install.rustc,
      install.host,
      install.sysroot,
      manifest ?? "",
      controls.noDefaultFeatures ? "no-default-features" : "default",
    ).slice(0, 32)}`,
  );
  const held = nested?.copy.lock;
  const warmLock = held ?? lockRun(`${warm}.lock`);
  const run = warmLock ? warm : join(runs, `run-${id}`);
  // Held for the whole run; the operating system releases it if this
  // process dies, so the next run's sweep can remove the folder.
  const lock = warmLock ?? lockRun(`${run}.lock`);
  const copy = join(run, "project");
  const project = nested ? join(copy, nested.dir) : copy;
  const cwd = manifest ? join(project, posix.dirname(manifest)) : project;
  const target = join(run, "target");
  const env = {
    ...install.base,
    CARGO_HOME: join(run, "cargo-home"),
    CARGO_TARGET_DIR: target,
    // A Cargo configuration may name another place for the build's own files.
    CARGO_BUILD_BUILD_DIR: target,
    CARGO_NET_OFFLINE: "true",
  };
  // No deadline unless a test sets one (setRunControls): the route's answer
  // must not depend on machine speed; the index's signal cancels a run.
  const bounded = (timeoutMs?: number) =>
    timeoutMs === undefined ? {} : { timeoutMs };
  const memory = controls.watch?.begin();
  const stop =
    signal && memory ? AbortSignal.any([signal, memory]) : (signal ?? memory);
  const options = (timeoutMs?: number) => ({
    cwd,
    ...bounded(timeoutMs ?? nested?.limitMs),
    maxBytes: controls.outputLimit ?? OUTPUT_LIMIT,
    guarded: true,
    ...(controls.inBackground ? { lowPriority: true } : {}),
    env,
    ...(stop ? { signal: stop } : {}),
    ...(controls.clock ? { clock: controls.clock } : {}),
  });
  try {
    signal?.throwIfAborted();
    await mkdir(run, { recursive: true, mode: 0o700 });
    const runReal = await realpath(run);
    // Observations only: when each step of a fresh run began.
    const marks: [string, number][] = [];
    const mark = (step: string) => marks.push([step, performance.now()]);
    const stagesOf = () => {
      mark("end");
      return Object.fromEntries(
        marks
          .slice(0, -1)
          .map(([step, at], i) => [step, Math.round(marks[i + 1]![1] - at)]),
      );
    };
    mark("copy");
    // The previous run's copy, in a warm folder, is never reused, but by the
    // next nested folder of the same pass: that one takes what is the same.
    const before = held && nested?.copy.fit;
    if (nested && warmLock && !held)
      Object.assign(nested.copy, { lock: warmLock, path: copy });
    if (!before && warmLock && !(await removeRun(copy)))
      return {
        unavailable: "the previous run's project copy cannot be removed",
      };
    if (nested) nested.copy.fit = undefined;
    // The captured files as the index has them: an edit made on disk after the
    // capture never reaches the run (Sol review of 3d7fe37e, item 4), so the
    // index is cached only under the key of what it read.
    const texts = new Map<string, string>();
    for (const { path, text } of nested?.files ?? [...sources, ...contexts])
      if (text !== undefined) texts.set(path, text);
    const checkout = nested?.checkout ?? root;
    await copyCounted(checkout, counted.files, texts, copy, before, signal);
    if (
      manifest &&
      (!confinedFile(join(project, manifest)) ||
        hasAnalyzerProject(project, manifest))
    )
      return {
        unavailable:
          "the selected Rust manifest changed or has a rust-analyzer project override",
      };
    // Only a lock that Cargo makes there is no change.
    const atStart =
      nested && warmLock ? copyState(copy, join(project, "Cargo.lock")) : "";
    // C-109: the verified Git link contents, in this copy only, verified
    // again after they are written.
    if (declared) {
      const problem = await applyRustInputs(project, declared, signal);
      if (problem) return problem;
    }
    if (
      manifest &&
      (existsSync(join(project, "Cargo.toml")) ||
        (await readFile(join(project, manifest), "utf8")) !==
          contexts.find((file) => file.path === manifest)?.text)
    )
      return {
        unavailable:
          "the selected Rust manifest no longer matches the captured checkout",
      };
    if (!manifest) {
      const unplaced = await linkPathDependencies(project, root, run, contexts);
      if (unplaced) return unplaced;
    }
    await crateCacheOverlay(install.cargoHome, env.CARGO_HOME);
    if (manifest) {
      const staged = directCargoConfigKey(
        project,
        manifest,
        workDir,
        env.CARGO_HOME,
        { run },
      );
      if (typeof staged !== "string") return staged;
      if (staged !== outside) return configChanged;
    }
    const macroManifests = macroConfigs
      ? new Map(
          contexts
            .filter((file) => basename(file.path) === "Cargo.toml")
            .map((file) => [join(project, file.path), file.text]),
        )
      : new Map<string, string | undefined>();
    const proofInputsMatch = () => {
      if (!macroConfigs || !macroManifests.has(join(project, "Cargo.toml")))
        return false;
      const lock = join(project, "Cargo.lock");
      try {
        return (
          confinedFile(lock) &&
          readFileSync(lock, "utf8") ===
            contexts.find((file) => file.path === "Cargo.lock")?.text &&
          [...macroManifests].every(
            ([path, text]) =>
              confinedFile(path) && readFileSync(path, "utf8") === text,
          ) &&
          directCargoConfigKey(root, "Cargo.toml", workDir, install.cargoHome, {
            aliasOnly: true,
          }) === macroConfigs &&
          directCargoConfigKey(project, "Cargo.toml", workDir, env.CARGO_HOME, {
            run,
            aliasOnly: true,
          }) === macroConfigs
        );
      } catch {
        return false;
      }
    };
    const macroInputsCaptured = proofInputsMatch();
    await mkdir(target, { recursive: true });
    signal?.throwIfAborted();
    const buildTarget = await cargoBuildTarget(install, env, options);
    if ("unavailable" in buildTarget) return buildTarget;
    const { targets, buildFor } = buildTarget;
    if (manifest && (buildFor !== install.host || controls.noDefaultFeatures))
      return {
        unavailable:
          "a selected Rust manifest requires the host target and default features",
      };
    // A build target whose standard library is not installed cannot build:
    // say so at once rather than run rust-analyzer to a partial index.
    if (
      buildFor !== install.host &&
      !existsSync(join(install.sysroot, "lib", "rustlib", buildFor, "lib"))
    )
      return {
        unavailable: `the build target ${buildFor} is not installed for this toolchain (rustup target add ${buildFor})`,
      };
    const capturedSources = manifest
      ? new Map(sources.map((file) => [file.path, file.text]))
      : undefined;
    mark("cargoFacts");
    const features = [
      ...(controls.noDefaultFeatures ? ["--no-default-features"] : []),
      ...(controls.allFeatures ? ["--all-features"] : []),
    ];
    const shorten = shortened(runReal, install.base.HOME);
    const cargoRun = await cargoRunFacts(install, env, options, {
      shorten,
      root,
      project,
      runReal,
      buildFor,
      targets,
      manifest,
      capturedSources,
      features,
      macroInputsCaptured,
      macroManifests,
    });
    if ("unavailable" in cargoRun) return cargoRun;
    const {
      partial,
      facts,
      units,
      macroMetadata,
      cfgFlags,
      resolvedFolders,
      packageDirs,
      registryPackages,
    } = cargoRun;
    // Without a lock, what cargo resolved from the cache is an input
    // (ResolvedInputs.registry), captured as it was when cargo resolved.
    const lockless =
      contexts.find((file) => file.path === lockPath(manifest))?.text ===
      undefined;
    const registry = lockless
      ? { cargoHome: install.cargoHome, packages: registryPackages }
      : undefined;
    const registryAtResolve = registry ? registryState(registry) : undefined;
    if (manifest && capturedSources) {
      const unchecked = await checkSelectedBinary(install.cargo, options, {
        partial,
        facts,
        buildFor,
        target,
        project,
        cwd,
        capturedSources,
      });
      if (unchecked) return unchecked;
    }
    const limitMs = controls.limitMs;
    const recording = await recordingSysroot(run, install.sysroot, project);
    mark("build");
    const built =
      "sysroot" in recording
        ? await builtProject(install, env, options, limitMs, {
            cargoRun,
            folder: run,
            outputs: target,
            project,
            sysroot: recording.sysroot,
            target: manifest ? buildFor : undefined,
            buildFor,
            features,
            shorten,
          })
        : undefined;
    const inputsOfScripts = () =>
      buildScriptInputs(target, cargoRun.packageDirs, {
        checkout,
        copy,
        run,
        runReal,
        counted: counted.files,
      });
    if (built && controls.completing) {
      const { declared: more } = await inputsOfScripts();
      if (more.size) return { declared: [...more.keys()] };
    }
    const scripts = built?.missing?.scripts.length ?? 0;
    if (scripts >= (controls.fewerScripts ?? Infinity))
      return { noBetter: true };
    const readsCargo = !hasAnalyzerProject(project, manifest ?? "Cargo.toml");
    if (!built && !readsCargo)
      return {
        unavailable:
          "the project has a rust-project.json, which rust-analyzer would read instead of Cargo.toml",
      };
    mark("analyzer");
    const indexed = await analyzerIndex(install.analyzer, options, limitMs, {
      shorten,
      run,
      config:
        "sysroot" in recording
          ? {
              ...config,
              cargo: {
                ...config.cargo,
                sysroot: recording.sysroot,
                ...(built ? { target: buildFor } : {}),
              },
            }
          : config,
      target,
      cwd,
      units,
      partial,
      signal,
      built,
      readsCargo,
      sources,
      readExpansions: () => recordedExpansions(recording, project, sources),
      took: (bytes) => controls.watch?.took(bytes),
    });
    if ("unavailable" in indexed)
      return indexed.crashed
        ? {
            unavailable: keepCrash(
              workDir,
              pass,
              key,
              install.analyzerVersion,
              indexed.unavailable,
            ),
            crashed: true,
          }
        : { ...indexed, unfit: true };
    const { scip, scipHash, missing, failures, inactive, elapsedMs } = indexed;
    const { withheld, expansions } = indexed;
    const builds = indexed.builds ? { builds: indexed.builds } : {};
    const { peakBytes } = indexed;
    // Only an index made from our project file has its marked versions.
    const indexedFacts: CargoFacts =
      built && indexed.builds
        ? { ...facts, ambiguousCrates: built.ambiguousCrates }
        : facts;
    // Sixth review D: decoded before anything is cached; an index that
    // cannot be read is reported and never kept.
    let documents: ScipDocument[];
    try {
      mark("decode");
      documents = analyzerDocuments(scip, facts, manifest, inactive);
    } catch (error) {
      return {
        unavailable: `rust-analyzer's index cannot be read: ${toolMessage(error instanceof Error ? error.message : String(error))}`,
      };
    }
    // Seventh review: validated completely before anything is cached. A
    // library root the index does not hold makes it partial, so it is
    // never kept, and an explicit index never reuses it.
    const indexedPaths = new Set(documents.map((doc) => doc.path));
    if (manifest && !documents.length)
      partial.push(
        "SCIP has no unique verified document for the selected Rust binary root",
      );
    for (const path of facts.libraryRoots)
      if (!indexedPaths.has(path))
        partial.push(`crate root ${path} is not in the index`);
    if (
      missing?.macros.length &&
      partial.length === missing.macros.length &&
      macroMetadata &&
      !facts.ambiguousCrates?.length &&
      !resolvedFolders.size &&
      !cfgFlags.length
    ) {
      if (
        proofInputsMatch() &&
        (await metadataOnlyMacros(
          macroMetadata,
          missing.macros,
          project,
          new Map(sources.map((file) => [join(project, file.path), file.text])),
          join(run, "macro-check"),
          install.cargo,
          options(limitMs),
        )) &&
        proofInputsMatch()
      )
        partial.length = 0;
    }
    mark("buildInputs");
    const { resolvedFiles, declared: more } = await inputsOfScripts();
    if (more.size && controls.completing) return { declared: [...more.keys()] };
    if (!(await stillCounted(checkout, counted.files, signal)))
      return {
        unavailable:
          "a file that the run has changed during the Rust toolchain run",
      };
    const lockText = contexts.find(
      (file) => file.path === lockPath(manifest),
    )?.text;
    const inputs: ResolvedInputs = {
      folders: [...resolvedFolders].sort(),
      files: [...resolvedFiles].sort(),
      ...(registry ? { registry } : {}),
      ...(Object.keys(built?.variables ?? {}).length
        ? { variables: built!.variables }
        : {}),
    };
    if (registry && registryState(registry) !== registryAtResolve)
      return {
        unavailable:
          "the Cargo cache changed for a resolved package during the Rust toolchain run",
      };
    mark("secondRun");
    // Only code behind a feature that is not on by itself waits for one.
    const refused =
      !controls.allFeatures && !manifest && hasOtherFeatures(cargoRun.metadata)
        ? await everyFeatureRefused(install.cargo, buildFor, options, shorten)
        : undefined;
    const secondRun: SecondRunFacts = {
      ...(peakBytes === undefined ? {} : { peakBytes }),
      ...(refused === undefined ? {} : { refused }),
    };
    mark("cacheState");
    if (
      (await crateCacheState(install.cargoHome, lockText, signal)) !==
      crateCache
    )
      return {
        unavailable: "the Cargo cache changed during the Rust toolchain run",
      };
    if (
      manifest &&
      (originalConfigs() !== outside ||
        directCargoConfigKey(project, manifest, workDir, env.CARGO_HOME, {
          run,
        }) !== outside)
    )
      return configChanged;
    if (declared && !(await nativeUnchanged(root, declared, signal)))
      return {
        unavailable:
          "the declared native inputs changed during the Rust toolchain run",
      };
    // As the run was: a variable it did not pass, only named, changes the key.
    const fingerprint = inputsFingerprint(inputs, {});
    const further: FurtherInputs = { root, inputs, fingerprint };
    let cacheIdentity: string | undefined;
    // A package's checkout folders, relative to the project; a package
    // whose folder Cargo did not report cannot be scoped, so the whole
    // index stays partial for it.
    const projectReal = await realpath(project);
    const inProject = (dir: string) =>
      [project, projectReal]
        .map((base) => relative(base, dir))
        .find((r) => !r.startsWith("..") && !isAbsolute(r))
        ?.split(sep)
        .join("/");
    if (nested && warmLock)
      nested.copy.fit =
        copyState(copy, join(project, "Cargo.lock")) === atStart
          ? counted.files
          : undefined;
    mark("gaps");
    const scriptGaps: ScriptGap[] = [];
    const inFolder = (dirs: readonly string[]) =>
      dirs.map(inProject).filter((dir) => dir !== undefined);
    /** Scripts that read what they had not, again: their answers may differ. */
    const without = new Map<string, string>();
    for (const [path, names] of more)
      for (const name of names) without.set(name, path);
    for (const name of new Set([
      ...(missing?.scripts ?? []),
      ...without.keys(),
    ])) {
      const dirs = packageDirs.get(name);
      if (!dirs) partial.push(`build script of ${name} did not finish`);
      else {
        const folders = inFolder(dirs);
        const { metadata } = cargoRun;
        const apart = inFolder(metadata ? foldersApart(metadata, name) : []);
        const below = apart.filter((dir) =>
          folders.some((own) => dir.startsWith(own && `${own}/`)),
        );
        scriptGaps.push({
          package: name,
          ...(without.has(name)
            ? { reason: `it reads ${without.get(name)}, which its run had not` }
            : whyUnfinished(name, built?.failures)),
          folders,
          ...(below.length ? { apart: below } : {}),
        });
      }
    }
    // Kept only when complete: a partial index or a failed proc macro may
    // come from the environment (a missing system library), which the key
    // does not see, so it is run again next time. An unfinished build
    // script is kept with its gaps: what the run answers stays right, and
    // queries need the kept index to treat it as current; the missing
    // answers come once a Rust input changes the key.
    if (!partial.length && !failures.files.size) {
      mark("write");
      cacheIdentity = await writeAnalyzerCache(
        workDir,
        stem,
        {
          partial,
          facts: indexedFacts,
          withheld,
          ...(scriptGaps.length ? { scriptGaps } : {}),
          inactive,
          expansions,
          ...builds,
          secondRun,
          analyzerMs: Math.round(elapsedMs),
          target: buildFor,
          cfgFlags,
          inputs,
          inputsFingerprint: fingerprint,
          scipHash,
        },
        scip,
      );
    }
    return {
      scip,
      documents,
      partial,
      withheld,
      scriptGaps,
      expansions,
      ...builds,
      secondRun,
      target: buildFor,
      cfgFlags,
      facts: indexedFacts,
      cached: false,
      ...(cacheIdentity ? { cacheIdentity } : {}),
      key: hashParts(key, fingerprint),
      further,
      elapsedMs,
      stages: stagesOf(),
    };
  } finally {
    // Never masks the run's own outcome: a folder that cannot be removed is
    // left for the next sweep. A warm folder keeps its Cargo home and target
    // folder, and is marked used now (the sweep removes long-unused ones).
    if (warmLock) {
      if (!nested) await removeRun(copy);
      await removeCargoConfig(env.CARGO_HOME);
      const now = new Date();
      await utimes(run, now, now).catch(() => {});
      // A pass over nested folders keeps it, with the copy.
      if (!nested) warmLock.close();
    } else {
      await removeRun(run);
      lock?.close();
      await rm(`${run}.lock`, { force: true }).catch(() => {});
    }
  }
}
