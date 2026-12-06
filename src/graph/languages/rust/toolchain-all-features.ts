// SPDX-License-Identifier: MIT
/**
 * The Rust route's second pass. rust-analyzer compiles one configuration,
 * default features, so a module behind a non-default feature
 * (`#[cfg(feature = "x")] mod m;`) is never indexed and its links get no
 * answer. When the default pass leaves Rust files unindexed, the route runs
 * again with every feature on and answers only those files, each answer
 * recording that configuration (D17 clarified: an answer holds for the
 * configuration it records). Features that cannot be on together may make
 * a build script fail; that withholds only what depends on it (#349), and
 * anything else that makes this pass partial leaves those files
 * source-only.
 */
import type { GraphFile, Json, ToolchainRequest } from "../../types.js";
import { fileFacts } from "../../identity.js";
import { joinScip, type JoinOutcome } from "./toolchain-join.js";
import { gapOf, withoutScriptOutputs } from "./toolchain-script-gaps.js";
import {
  runAnalyzer,
  type AnalyzerRun,
  type RunControls,
  type RustInstallation,
} from "./toolchain.js";
import type { routeKey } from "./toolchain-key.js";

type Files = readonly GraphFile[];

/** One pass's answers for `files`, withholding what its gaps reach. */
export function joinPass(
  run: AnalyzerRun,
  files: Files,
  projectId: string,
  standardImpls: ReadonlyMap<string, string>,
) {
  const withheld = { ...run.withheld };
  const gapSymbols = new Set<string>();
  for (const file of files) {
    const gap = gapOf(run.scriptGaps, file.path);
    if (!gap) continue;
    withheld[file.path] ??= `build script of ${gap.package} did not finish`;
    for (const symbol of fileFacts(projectId, file).symbols)
      gapSymbols.add(symbol.id);
  }
  const joined = joinScip(
    run.documents,
    files
      .filter(
        (file) =>
          file.result.status !== "failed" &&
          !(file.path in withheld) &&
          (!run.facts.selected || file.path === run.facts.selected.source),
      )
      .map((file) => ({
        path: file.path,
        text: file.text,
        result: file.result,
        symbolIds: fileFacts(projectId, file).symbols.map((s) => s.id),
      })),
    { ...run.facts, standardImpls },
  );
  const scriptWithheld = withoutScriptOutputs(
    joined,
    run.scriptGaps,
    gapSymbols,
  );
  return { joined, withheld, scriptWithheld };
}

/** The `degraded` report entries of a pass. */
export const degraded = (run: AnalyzerRun) =>
  run.scriptGaps.map((gap) => `build script of ${gap.package} did not finish`);

/**
 * Runs the second pass for `files` (those the default pass did not index)
 * and merges its answers into `joined`. Returns the report note's entry.
 */
export async function allFeaturesPass(
  request: ToolchainRequest,
  args: {
    root: string;
    install: RustInstallation;
    rust: Files;
    files: Files;
    contexts: readonly { path: string; text?: string | undefined }[];
    workDir: string;
    base: Awaited<ReturnType<typeof routeKey>>;
    controls: RunControls;
    /** A query's check or a source-first index loads a kept pass only. */
    cacheOnly: boolean;
    projectId: string;
    standardImpls: ReadonlyMap<string, string>;
    configuration: (run: AnalyzerRun) => string;
  },
  joined: JoinOutcome,
  configurations: Map<string, string>,
): Promise<Record<string, Json>> {
  const { files } = args;
  const entry: Record<string, Json> = { files: files.length };
  let run: Awaited<ReturnType<typeof runAnalyzer>>;
  try {
    run = await runAnalyzer(
      args.root,
      args.install,
      args.rust.map((f) => ({ path: f.path, text: f.text, hash: f.hash })),
      args.contexts,
      args.workDir,
      args.base,
      request.signal,
      { ...args.controls, allFeatures: true },
      undefined,
      undefined,
      args.cacheOnly,
    );
  } catch (error) {
    if (request.signal?.aborted) throw error;
    return {
      ...entry,
      state: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  if ("pending" in run) return { ...entry, state: "pending" };
  if ("unavailable" in run)
    return { ...entry, state: "unavailable", reason: run.unavailable };
  const configuration = args.configuration(run);
  const indexed = new Set(run.documents.map((doc) => doc.path));
  const partial = [
    ...run.partial,
    ...run.facts.libraryRoots
      .filter((path) => !indexed.has(path))
      .map((path) => `crate root ${path} is not in the index`),
  ];
  const common = {
    ...entry,
    configuration,
    cached: run.cached,
    ...(run.scriptGaps.length ? { degraded: degraded(run) } : {}),
  };
  if (partial.length)
    return {
      ...common,
      state: "partial",
      reason: partial[0]!,
      partial: partial.slice(0, 20),
    };
  // Every file supplies definitions; only `files` take this pass's answers.
  const pass = joinPass(run, args.rust, args.projectId, args.standardImpls);
  const answered = new Set(files.map((file) => file.path));
  for (const [file, group] of pass.joined.answers)
    if (answered.has(file)) {
      joined.answers.set(file, group);
      configurations.set(file, configuration);
    }
  for (const [file, group] of pass.joined.libraryAnswers)
    if (answered.has(file)) {
      joined.libraryAnswers.set(file, group);
      configurations.set(file, configuration);
    }
  for (const [file, set] of pass.joined.localAnswers)
    if (answered.has(file)) joined.localAnswers.set(file, set);
  for (const [file, group] of pass.joined.traces)
    if (answered.has(file)) joined.traces.set(file, group);
  // A receiver's trace is its enclosing function's, kept by function id.
  for (const [id, trace] of pass.joined.functionTraces)
    if (!joined.functionTraces.has(id)) joined.functionTraces.set(id, trace);
  return {
    ...common,
    state: "used",
    documents: pass.joined.documents,
    answeredFiles: answered.size,
    buildScriptWithheld: pass.scriptWithheld,
    join: pass.joined.counts as unknown as Json,
  };
}
