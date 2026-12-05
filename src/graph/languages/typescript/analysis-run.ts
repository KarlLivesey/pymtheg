// SPDX-License-Identifier: MIT
// One full (or scoped) analysis over a project model: every project group's
// extraction, tied configs merged, and the facts every result records.
import type {
  AnalyzedFile,
  GraphFile,
  Json,
  ParseResult,
} from "../../types.js";
import { recoverCompilerBaseline } from "./compiler-baseline.js";
import type { TargetFact } from "./extract.js";
import { libraryReader } from "./library.js";
import {
  syntaxFailure,
  type ProjectGroup,
  type ProjectModel,
} from "./project.js";
import { diagnosticSet } from "./syntax-retry.js";
import {
  type AnalyzeContext,
  groupName,
  MODULE_VERSION,
  resultProgram,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import { analyzeGroup, type GroupRun } from "./analysis-group.js";
import { mergeTied } from "./analysis-merge.js";
import { assume, failed, failedDigest } from "./analysis-results.js";
import type { Scope } from "./analysis-session.js";

/** What a project analysis reads of the analysis it is part of. */
export interface RunInputs {
  readonly files: readonly GraphFile[];
  readonly dependencyInputs: AnalyzeContext["dependencyInputs"];
  readonly hooks: TypeScriptModuleOptions;
  /** A failed file a loading program may read (see `analyze`). */
  readonly quiet: (path: string) => boolean;
  /** Called once per file, when its first result is delivered. */
  readonly progress?: ((path: string) => void) | undefined;
}

export function runAnalysis(
  inputs: RunInputs,
  model: ProjectModel,
  scope?: Scope,
): AnalyzedFile[] {
  const { files, dependencyInputs } = inputs;
  const libraries = libraryReader(
    model.manifests,
    files,
    model.workspaceRoots,
    model.workspaceBoundaries,
    model.workspaceCatalogs,
    dependencyInputs,
  );
  const byPath = new Map(files.map((file) => [file.path, file]));
  const captured = new Set(byPath.keys());
  const results: AnalyzedFile[] = [];
  // A broken config or manifest fails only the files it governs, not the module.
  // (A scoped analysis delivers these itself.)
  if (!scope)
    for (const [path, message] of model.failures)
      results.push({ path, result: failed(message) });
  const tiedResults = new Map<string, ParseResult[]>();
  /** Projects analysed so far: the captured files their programs loaded. */
  const loadedBy = new Map<ProjectGroup, Set<string>>();
  /** The failed files each project's program asked for (C-38). */
  const askedBy = new Map<ProjectGroup, ReadonlySet<string>>();
  const delivered = new Set<string>();
  const deliver = (path: string, result: ParseResult) => {
    if (inputs.progress && !delivered.has(path)) {
      delivered.add(path);
      inputs.progress(path);
    }
    if (model.ties.has(path))
      tiedResults.set(path, [...(tiedResults.get(path) ?? []), result]);
    else results.push({ path, result });
  };
  /**
   * One rule for a file the compiler threw on while a later project was
   * analysed, when earlier projects had already published or read it:
   * the store has one result per file, so it is failed for the store.
   * Its published result becomes the failed-file result; published links
   * that target it are `target-unavailable`; and every other link of a
   * project whose program read it is flagged
   * `no-unseen-declarations` (computed with a file the store now calls
   * unreadable: unverified, W2-D).
   */
  const retract = (path: string, message: string) => {
    const readers = new Set<string>();
    for (const [group, loaded] of loadedBy)
      if (loaded.has(path)) readers.add(groupName(group));
    const redecide = (result: ParseResult): ParseResult => {
      if (result.status === "failed") return result;
      const data = result.data as
        | { project?: string | null; inferredProgram?: string }
        | undefined;
      const read =
        data?.project !== undefined && readers.has(resultProgram(data));
      return {
        ...result,
        links: result.links.map((link) => {
          const data = (link.data ?? {}) as { [key: string]: Json };
          const targets = (data.targets ?? []) as unknown as TargetFact[];
          if (targets.some((target) => target.file === path)) {
            const next: { [key: string]: Json } = {
              ...data,
              reason: "target-unavailable",
            };
            delete next.targets;
            delete next.libraryFacts;
            delete next.mergedGlobal;
            return { ...link, data: next };
          }
          if (
            !read ||
            link.kind === "contains" ||
            data.reason === "invalid-code"
          )
            return link;
          const next = { ...data };
          assume(next, "no-unseen-declarations");
          return { ...link, data: next };
        }),
      };
    };
    for (const item of results)
      item.result =
        item.path === path ? failed(message) : redecide(item.result);
    for (const [other, variants] of tiedResults)
      tiedResults.set(
        other,
        variants.map((variant) =>
          other === path ? failed(message) : redecide(variant),
        ),
      );
  };
  const run: GroupRun = {
    model,
    scope,
    hooks: inputs.hooks,
    quiet: inputs.quiet,
    captured,
    byPath,
    libraries,
    deliver,
    retract,
    loadedBy,
    askedBy,
  };
  for (const group of model.groups) analyzeGroup(run, group);
  for (const [path, variants] of tiedResults)
    results.push({
      path,
      result: mergeTied(
        variants,
        model.ties.get(path)!.map((group) => group.config),
      ),
    });
  // Every result names the programs that loaded its file (C-38): an edit
  // of the file is compared in each of them before other files' results
  // are kept. A failed file names the programs that asked for it: an
  // edit read by one of those is never scoped.
  if (!scope)
    for (const item of results) {
      const data = item.result.data as { [key: string]: Json } | undefined;
      if (data?.analyzer !== MODULE_VERSION) continue;
      const names = new Set<string>();
      for (const [group, loaded] of item.result.status === "failed"
        ? askedBy
        : loadedBy)
        if (loaded.has(item.path)) names.add(groupName(group));
      item.result = {
        ...item.result,
        data: { ...data, loadedBy: [...names].sort() },
      };
    }
  // Every result records the digest of the module's failed files and
  // their content, so an unchanged re-index can recognise them (above).
  // (A scoped analysis parses only some files: it keeps the edited
  // file's recorded digest, the failed files being the same.)
  const failedFilesDigest =
    !scope &&
    failedDigest(
      files
        .filter((file) => model.syntaxFailures.has(file.path))
        .map((file) => [file.path, file.hash] as const),
    );
  if (failedFilesDigest)
    for (const item of results) {
      const data = item.result.data as { [key: string]: Json } | undefined;
      if (data?.analyzer === MODULE_VERSION)
        item.result = {
          ...item.result,
          data: { ...data, failedFilesDigest },
        };
    }
  // Only failures reproduced from this file alone may outlive a project
  // analysis. Config/ownership failures, compiler/checker limits, internal
  // exceptions and diagnostics added by a Program remain retryable. Compare
  // the whole diagnostic set: a local syntax error must not hide another,
  // context-dependent failure. Tied configs may order diagnostics differently.
  for (const item of results) {
    if (
      item.result.status !== "failed" ||
      item.result.failureKind === "transient"
    )
      continue;
    const file = byPath.get(item.path)!;
    // Recover the harness transcript after ordinary analysis. Other
    // programs still cannot import it as a single TypeScript file or
    // acquire its isolated declarations as globals.
    if (!scope && model.syntaxFailures.has(item.path)) {
      const baseline = recoverCompilerBaseline(file.path, file.text);
      if (baseline) {
        item.result = {
          ...baseline,
          data: {
            ...(item.result.data as Record<string, Json> | undefined),
            ...(baseline.data as Record<string, Json>),
          },
        };
        continue;
      }
    }
    const local = syntaxFailure(file.path, file.text);
    if (
      local &&
      diagnosticSet(local.diagnostics) ===
        diagnosticSet(item.result.diagnostics)
    )
      item.result = { ...item.result, failureKind: "content" };
  }
  return results;
}
