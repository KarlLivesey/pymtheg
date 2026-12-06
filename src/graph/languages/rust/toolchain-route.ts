// SPDX-License-Identifier: MIT
/**
 * C-43: the Rust toolchain route for one analysis. Runs rust-analyzer (or
 * reads its cached index), joins the index to the snapshot's parsed links
 * and returns each link's checkout answer, with a report note saying what
 * happened. Source-only links stand wherever there is no answer.
 */
import { mkdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  ContextFile,
  GraphFile,
  Json,
  ToolchainRequest,
} from "../../types.js";
import type { JoinOutcome } from "./toolchain-join.js";
import {
  allFeaturesPass,
  degraded,
  joinPass,
} from "./toolchain-all-features.js";
import { featureGated } from "./toolchain-feature-gates.js";
import { inputsReport, verifyRustInputs } from "./toolchain-inputs.js";
import {
  cargoHomeFor,
  installation,
  manifestPlan,
  prepareRun,
  resolvedKey,
  routeKey,
  runAnalyzer,
  sweepStaleRuns,
  verifiedStandardImpls,
  type RunControls,
} from "./toolchain.js";

/** D24: a library answer as the analysis applies it (no evidence yet). */
export interface LibraryAnswer {
  ecosystem: "cargo" | "rust-std";
  unit: string;
  symbol: string;
  version?: string;
  versionSource?: string;
}

export interface RouteAnswers {
  /** Per file, per parsed link index: the checkout symbol id. */
  answers: Map<string, Map<number, string>>;
  localAnswers: JoinOutcome["localAnswers"];
  /** Per file, per parsed link index: the library answer (D24). */
  libraryAnswers: Map<string, Map<number, LibraryAnswer>>;
  /** Design B: each answered link's trace, and each function's. */
  traces: JoinOutcome["traces"];
  functionTraces: JoinOutcome["functionTraces"];
  rustAnalyzer: string;
  configuration: string;
  /** Files answered by the all-features pass, with its configuration. */
  configurations?: ReadonlyMap<string, string>;
}

/** Test hooks for the run (controlled clock and limit). */
let controls: RunControls = {};
export const setRunControls = (next: RunControls) => {
  controls = next;
};

/** Check the stored route key, observing payload reads that satisfy an index. */
export function resolvedRustRouteKey(
  directory: string,
  key: string,
  signal?: AbortSignal,
  expectedCacheIdentity?: string,
): Promise<string | null> {
  return resolvedKey(
    directory,
    key,
    expectedCacheIdentity === undefined ? {} : controls,
    signal,
    expectedCacheIdentity,
  );
}

const stale = (request: ToolchainRequest, reason: string) =>
  request.note({ status: "stale", reason });

/**
 * The route never makes the source-only result worse (C-43 review): any
 * failure other than cancellation is reported as `unavailable` with its
 * reason, and the source-only rows stand. A failure after the route's key
 * is known records that key (fifth review), so a warm query on an unchanged
 * checkout finds the index current instead of running the route again; any
 * change to an input of the key runs it again.
 */
export async function rustRoute(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
): Promise<RouteAnswers | undefined> {
  if (request.rustRefresh?.mode === "defer") {
    stale(request, "Rust toolchain answers are pending refresh");
    return undefined;
  }
  const known: { key?: string } = {};
  try {
    return await route(request, projectId, files, contextFiles, known);
  } catch (error) {
    if (request.signal?.aborted) throw error;
    const reason = `the toolchain route failed: ${error instanceof Error ? error.message : String(error)}`;
    if (request.rustRefresh?.mode === "check") {
      stale(request, reason);
      return undefined;
    }
    request.note({
      status: "unavailable",
      reason,
      ...(known.key === undefined ? {} : { key: known.key }),
    });
    return undefined;
  }
}

async function route(
  request: ToolchainRequest,
  projectId: string,
  files: readonly GraphFile[],
  contextFiles: readonly ContextFile[],
  /** The route's key once it is known, for a failure after that point. */
  known: { key?: string },
): Promise<RouteAnswers | undefined> {
  const previous =
    request.rustRefresh?.mode === "check" ? request.rustRefresh : undefined;
  const unavailable = (reason: string) => {
    if (previous) {
      stale(request, reason);
      return undefined;
    }
    request.note({
      status: "unavailable",
      reason,
      ...(known.key === undefined ? {} : { key: known.key }),
    });
    return undefined;
  };
  if (!files.length) return unavailable("no Rust files");
  let root: string;
  try {
    root = await realpath(resolve(request.root));
  } catch {
    return unavailable(`the project root ${request.root} cannot be read`);
  }
  const rust = files.filter(
    (file) => file.module === "rust" && file.path.endsWith(".rs"),
  );
  const contexts = contextFiles.map((file) => ({
    path: file.path,
    text: file.status === "clean" ? file.text : undefined,
  }));
  const plan = manifestPlan(root, contexts, request.rustManifest);
  if ("unavailable" in plan) return unavailable(plan.unavailable);
  const workDir = resolve(request.workDir, "rust");
  // Folders of runs that are no longer live (killed, or not cleaned up).
  await sweepStaleRuns(workDir);
  if (plan.manifest && !previous) await mkdir(workDir, { recursive: true });
  const selected = plan.manifest
    ? prepareRun(
        root,
        { cargoHome: cargoHomeFor(request.environment) },
        contexts,
        workDir,
        plan.manifest,
      )
    : undefined;
  if (selected && "unavailable" in selected)
    return unavailable(selected.unavailable);
  const install = await installation(
    request.setting,
    request.environment,
    workDir,
    request.root,
    request.signal,
    previous?.probe,
  );
  if ("unavailable" in install) return unavailable(install.unavailable);
  // The cheap checks, as the warm query's key makes them.
  const cheap = selected ?? prepareRun(root, install, contexts, workDir);
  if ("unavailable" in cheap) return unavailable(cheap.unavailable);
  // C-109: this machine's declared compiler inputs, verified before the key.
  let prepared = cheap;
  if (request.rustInputs) {
    const verified = await verifyRustInputs(
      root,
      request.rustInputs,
      install.base.PATH ?? "",
      request.signal,
    );
    if ("unavailable" in verified)
      return unavailable(`declared compiler inputs: ${verified.unavailable}`);
    prepared = { ...cheap, inputs: verified };
  }
  const base = await routeKey(
    root,
    install,
    rust.map((file) => ({ path: file.path, hash: file.hash })),
    contexts,
    prepared,
    request.signal,
  );
  // The verified cache load reports its key and retains its exact bytes.
  known.key = base.key;
  const run = await runAnalyzer(
    root,
    install,
    rust.map((file) => ({ path: file.path, text: file.text, hash: file.hash })),
    contexts,
    workDir,
    base,
    request.signal,
    controls,
    (key) => {
      known.key = key;
    },
    previous?.key,
    request.rustRefresh?.mode === "source-first",
  );
  if ("pending" in run) {
    request.note({
      status: "stale",
      pending: true,
      reason:
        "Rust toolchain answers are pending: the route runs after this index",
    });
    return undefined;
  }
  if ("unavailable" in run) return unavailable(run.unavailable);
  known.key = run.key;
  const standardImpls = await verifiedStandardImpls(install, request.signal);
  if (standardImpls.stamp !== base.standardImpls.stamp)
    return unavailable("standard-library implementation evidence changed");
  // Decoded by the run, before it was cached (sixth review D).
  const documents = run.documents;
  // A library root rust-analyzer did not index: its files have no answers.
  const indexed = new Set(documents.map((doc) => doc.path));
  // The run checks roots before caching; a cached index is complete.
  const partial = [
    ...new Set([
      ...run.partial,
      ...(run.facts.selected &&
      !rust.some(
        (file) =>
          file.path === run.facts.selected!.source &&
          file.result.status === "clean",
      )
        ? ["the selected Rust binary root has no clean source parse"]
        : []),
      ...run.facts.libraryRoots
        .filter((path) => !indexed.has(path))
        .map((path) => `crate root ${path} is not in the index`),
    ]),
  ];
  const binary = run.facts.selected;
  const configuration =
    configurationFor(install, run.target, run.cfgFlags) +
    (binary ? `, manifest ${plan.manifest}, bin ${binary.name}` : "");
  // Files where a proc macro failed to expand give no answers, nor do the
  // files of a package whose build script did not finish.
  const { joined, withheld, scriptWithheld } = joinPass(
    run,
    rust,
    projectId,
    standardImpls.methods,
  );
  // Rust files the default configuration does not compile (a module behind
  // a non-default feature): a second pass with every feature on.
  const configurations = new Map<string, string>();
  const unindexed = rust.filter(
    (file) =>
      file.result.status !== "failed" &&
      !indexed.has(file.path) &&
      !(file.path in withheld),
  );
  const allFeatures =
    !partial.length &&
    !plan.manifest &&
    featureGated(unindexed, rust, contexts)
      ? await allFeaturesPass(
          request,
          {
            root,
            install,
            rust,
            files: unindexed,
            contexts,
            workDir,
            base,
            controls,
            cacheOnly:
              !!previous || request.rustRefresh?.mode === "source-first",
            projectId,
            standardImpls: standardImpls.methods,
            configuration: (second) =>
              configurationFor(install, second.target, second.cfgFlags).replace(
                "default features",
                "all features",
              ),
          },
          joined,
          configurations,
        )
      : undefined;
  request.note({
    status: "available",
    rustAnalyzer: install.analyzer,
    version: install.analyzerVersion,
    rustc: install.rustcVersion,
    probe: {
      stamp: install.stamp,
      analyzerVersion: install.analyzerVersion,
      rustcVersion: install.rustcVersion,
      sysroot: install.sysroot,
      host: install.host,
      identity: install.identity,
      configuration: install.configuration,
      ...(install.rustupToolchain
        ? { rustupToolchain: install.rustupToolchain }
        : {}),
    },
    ...(install.rustupToolchain ? { toolchain: install.rustupToolchain } : {}),
    configuration,
    target: run.target,
    cached: run.cached,
    ...(run.cacheIdentity ? { cacheIdentity: run.cacheIdentity } : {}),
    key: run.key,
    ...(prepared.inputs ? { inputs: inputsReport(prepared.inputs) } : {}),
    // An observation only; nothing depends on it.
    analyzerMs: Math.round(run.elapsedMs),
    documents: joined.documents,
    partial,
    ...(run.scriptGaps.length
      ? { degraded: degraded(run), buildScriptWithheld: scriptWithheld }
      : {}),
    ...(allFeatures ? { allFeatures } : {}),
    withheld: withheld as unknown as Json,
    join: joined.counts as unknown as Json,
  });
  // A partial index answers no link: a missing build script output or
  // dependency can make rust-analyzer name another item of the same name.
  if (partial.length) return undefined;
  // D24: a dependency's version is the lockfile's, recorded only when the
  // root Cargo.lock (a clean context file) lists that package at exactly the
  // version rust-analyzer resolved; never a standard-library version.
  const lock = contextFiles.find(
    (file) => file.path === "Cargo.lock" && file.status === "clean",
  )?.text;
  const locked = new Set<string>();
  if (lock)
    for (const block of lock.split(/^\[\[package\]\]\s*$/m).slice(1)) {
      const name = /^name = "([^"]+)"/m.exec(block)?.[1];
      const version = /^version = "([^"]+)"/m.exec(block)?.[1];
      if (name && version) locked.add(`${name} ${version}`);
    }
  const libraryAnswers = new Map<string, Map<number, LibraryAnswer>>();
  for (const [path, group] of joined.libraryAnswers) {
    const out = new Map<number, LibraryAnswer>();
    for (const [index, key] of group)
      out.set(index, {
        ecosystem: key.ecosystem,
        unit: key.unit,
        symbol: key.symbol,
        ...(key.ecosystem === "cargo" &&
        locked.has(`${key.unit} ${key.scipVersion}`)
          ? { version: key.scipVersion, versionSource: "Cargo.lock" }
          : {}),
      });
    libraryAnswers.set(path, out);
  }
  return {
    answers: joined.answers,
    localAnswers: joined.localAnswers,
    libraryAnswers,
    traces: joined.traces,
    functionTraces: joined.functionTraces,
    rustAnalyzer: install.analyzerVersion,
    configuration,
    ...(configurations.size ? { configurations } : {}),
  };
}

/**
 * The configuration as it ran: the host, or the configured build target,
 * and the `--cfg` flags the Cargo configuration's rustflags add.
 */
const configurationFor = (
  install: { configuration: string; host: string },
  target: string,
  cfgFlags: readonly string[] = [],
) =>
  (target === install.host
    ? install.configuration
    : install.configuration.replace(
        `${install.host} (host)`,
        `${target} ([build] target)`,
      )) +
  (cfgFlags.length
    ? `, rustflags ${cfgFlags.map((flag) => `--cfg ${flag}`).join(" ")}`
    : "");
