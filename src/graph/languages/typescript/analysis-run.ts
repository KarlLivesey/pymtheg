// SPDX-License-Identifier: MIT
// One full (or scoped) analysis over a project model: every project group's
// extraction, tied configs merged, and the facts every result records.
import { isNestingFailure } from "./nesting-limit.js";
import { reachingNames, type ReachingNames } from "./assumption-reach.js";
import { recordedNames } from "./reaching-names.js";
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
  toVirtual,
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
import {
  analyzeGroup,
  analyzeProjects,
  type GroupRun,
} from "./analysis-group.js";
import { inGroupOrder, type GroupEvent } from "./analysis-order.js";
import { projectRuns } from "./shared-projects.js";
import { mergeTied } from "./analysis-merge.js";
import { assume, failed, failedDigest } from "./analysis-results.js";
import { inScope, type Scope } from "./analysis-session.js";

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

/** Where a full analysis hands results over as it has them (`emit`). */
export interface ResultSink {
  readonly emit: (file: AnalyzedFile) => void;
  readonly reviseEmitted: (
    revise: (file: AnalyzedFile) => AnalyzedFile,
  ) => void;
}

/**
 * How a published result changes when the compiler threw on `path` while a
 * later project was analysed (see `retract` below).
 */
function retraction(
  path: string,
  readers: ReadonlySet<string>,
): (result: ParseResult) => ParseResult {
  return (result) => {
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
        if (!read || link.kind === "contains" || data.reason === "invalid-code")
          return link;
        const next = { ...data };
        assume(next, "no-unseen-declarations");
        return { ...link, data: next };
      }),
    };
  };
}

/** For each file, the names of the programs that loaded (or asked for) it. */
function programsByFile(
  programs: ReadonlyMap<ProjectGroup, ReadonlySet<string>>,
): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  for (const [group, paths] of programs) {
    const name = groupName(group);
    for (const path of paths) {
      const names = byFile.get(path);
      if (names) names.add(name);
      else byFile.set(path, new Set([name]));
    }
  }
  return byFile;
}

/** The names by which programs' assumptions reach files, by program name. */
function namesByProgram(
  programs: ReadonlyMap<ProjectGroup, ReachingNames>,
): Map<string, ReachingNames> {
  const byName = new Map<string, ReachingNames>();
  for (const [group, names] of programs) {
    const name = groupName(group);
    byName.set(name, reachingNames([byName.get(name), names])!);
  }
  return byName;
}

/**
 * Analyses every project group. With a sink (a full analysis), each valid
 * result is emitted when its project is done, so the results of the whole
 * project are never held. What later projects decide about an emitted
 * result (a retraction, the programs that loaded its file, the failed-files
 * digest) is applied to it in one pass at the end, in the same order as to
 * the results held here. Failed and tied results are returned.
 */
export function runAnalysis(
  inputs: RunInputs,
  model: ProjectModel,
  scope?: Scope,
  sink?: ResultSink,
): AnalyzedFile[] {
  const analysis = openAnalysis(inputs, model, scope, sink);
  if (scope) analyzeScope(analysis.run, model, scope);
  else analyzeAll(analysis.run, model, !!sink);
  return analysis.close();
}

/** Analyses the groups of a scope: the edited file's own first, then, unless
 * `goesOn` says that it is in vain, the others. */
function analyzeScope(run: GroupRun, model: ProjectModel, scope: Scope): void {
  const root = toVirtual(scope.path);
  const paths = [scope.path, ...(scope.also ?? [])];
  const owns = ({ roots }: ProjectGroup) => roots.includes(root);
  const groups = model.groups.filter(({ roots }) =>
    roots.some((each) => inScope(scope, each.slice(1))),
  );
  const own = groups.filter(owns);
  // The results of a file that several projects own are merged in their order.
  const inOrder = paths.some((path) => model.ties.has(path))
    ? groups
    : [...own, ...groups.filter((group) => !owns(group))];
  for (const [at, group] of inOrder.entries()) {
    // One that broke is not used: its other groups need not run.
    if (scope.broken) break;
    if (at === own.length && inOrder !== groups && !scope.goesOn()) break;
    analyzeGroup(run, group);
  }
}

/** Analyses every project group here, those that can share a program
 * together; what they deliver is applied in the model's order. */
function analyzeAll(run: GroupRun, model: ProjectModel, emitting: boolean) {
  const arrive = inGroupOrder(run, emitting);
  for (const indexes of projectRuns(model)) {
    const groups = indexes.map((index) => model.groups[index]!);
    const loadedBy: GroupRun["loadedBy"] = new Map();
    const askedBy: GroupRun["askedBy"] = new Map();
    const namedBy: GroupRun["namedBy"] = new Map();
    let events: GroupEvent[] = [];
    analyzeProjects(
      {
        ...run,
        deliver: (path, result) => events.push({ deliver: [path, result] }),
        retract: (path, message) => events.push({ retract: [path, message] }),
        loadedBy,
        askedBy,
        namedBy,
      },
      groups,
      (group) => {
        arrive(indexes[groups.indexOf(group)]!, {
          events,
          loaded: loadedBy.get(group),
          asked: askedBy.get(group),
          names: namedBy.get(group),
        });
        events = [];
        loadedBy.delete(group);
        askedBy.delete(group);
        namedBy.delete(group);
      },
    );
  }
}

/** An analysis in progress: its groups run through `run`, then `close`. */
export interface OpenAnalysis {
  readonly run: GroupRun;
  /** Merges tied results and finishes every result (see `runAnalysis`). */
  readonly close: () => AnalyzedFile[];
}

/** The state and steps of `runAnalysis`, for a caller that runs the groups. */
export function openAnalysis(
  inputs: RunInputs,
  model: ProjectModel,
  scope?: Scope,
  sink?: ResultSink,
): OpenAnalysis {
  const { files, dependencyInputs } = inputs;
  const streaming = scope ? undefined : sink;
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
  /**
   * Each emitted result's place in the analysis: a running count, or, when
   * groups run in parallel, the group's index then the event's within it.
   */
  const emittedOrder: number[] = [];
  let nextOrder = 0;
  /** Retractions, each applied to the emitted results ordered before it. */
  const retractions: {
    before: number;
    path: string;
    message: string;
    redecide: (result: ParseResult) => ParseResult;
  }[] = [];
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
  const namedBy: GroupRun["namedBy"] = new Map();
  const delivered = new Set<string>();
  const deliver = (path: string, result: ParseResult, order = nextOrder++) => {
    if (inputs.progress && !delivered.has(path)) {
      delivered.add(path);
      inputs.progress(path);
    }
    if (model.ties.has(path))
      tiedResults.set(path, [...(tiedResults.get(path) ?? []), result]);
    else if (streaming && result.status !== "failed") {
      streaming.emit({ path, result });
      emittedOrder.push(order);
    } else results.push({ path, result });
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
  const retract = (path: string, message: string, order = nextOrder++) => {
    const readers = new Set<string>();
    for (const [group, loaded] of loadedBy)
      if (loaded.has(path)) readers.add(groupName(group));
    const redecide = retraction(path, readers);
    if (streaming) retractions.push({ before: order, path, message, redecide });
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
    namedBy,
  };
  const close = (): AnalyzedFile[] => {
    for (const [path, variants] of tiedResults)
      results.push({
        path,
        result: mergeTied(
          variants,
          model.ties.get(path)!.map((group) => group.config),
        ),
      });
    // Every result records the digest of the module's failed files and
    // their content, so an unchanged re-index can recognise them (index.ts).
    // (A scoped analysis parses only some files: it keeps the edited
    // file's recorded digest, the failed files being the same.)
    const failedFilesDigest =
      !scope &&
      failedDigest(
        files
          .filter((file) => model.syntaxFailures.has(file.path))
          .map((file) => [file.path, file.hash] as const),
      );
    // Each file's programs, by path, built once when the results are
    // finished: asking every project for every result was quadratic in a
    // checkout of thousands of inferred projects.
    let loading: Map<string, Set<string>> | undefined;
    let asking: Map<string, Set<string>> | undefined;
    let recorded: ReturnType<typeof recordedNames> | undefined;
    const finish = (item: AnalyzedFile): AnalyzedFile => {
      let result = item.result;
      // Every result names the programs that loaded its file (C-38): an
      // edit of the file is compared in each of them before other files'
      // results are kept. A failed file names the programs that asked for
      // it: an edit read by one of those is never scoped.
      if (!scope) {
        const data = result.data as { [key: string]: Json } | undefined;
        if (data?.analyzer === MODULE_VERSION) {
          const isFailed = result.status === "failed";
          const programs = isFailed
            ? (asking ??= programsByFile(askedBy))
            : (loading ??= programsByFile(loadedBy));
          const names = programs.get(item.path) ?? new Set<string>();
          recorded ??= recordedNames(
            (loading ??= programsByFile(loadedBy)),
            namesByProgram(namedBy),
          );
          result = {
            ...result,
            data: {
              ...data,
              loadedBy: [...names].sort(),
              ...(!isFailed && recorded(item.path)),
            },
          };
        }
      }
      if (failedFilesDigest) {
        const data = result.data as { [key: string]: Json } | undefined;
        if (data?.analyzer === MODULE_VERSION)
          result = { ...result, data: { ...data, failedFilesDigest } };
      }
      // Only failures reproduced from this file alone, or from the captured
      // configs, may outlive a project analysis: a config or a base of one that
      // changes, comes or goes has it analysed again. Compiler/checker limits,
      // internal exceptions and diagnostics added by a Program remain retryable.
      // Compare the whole diagnostic set: a local syntax error must not hide
      // another, context-dependent failure. Tied configs may order diagnostics
      // differently.
      if (
        result.status === "failed" &&
        result.failureKind !== "transient" &&
        (isNestingFailure(result.diagnostics[0]?.message ?? "") ||
          (model.configFailures.has(item.path) &&
            result.diagnostics[0]?.message === model.failures.get(item.path)))
      )
        // The limit is read from the file's text alone (nesting-limit.ts).
        result = { ...result, failureKind: "content" };
      else if (
        result.status === "failed" &&
        result.failureKind !== "transient"
      ) {
        const file = byPath.get(item.path)!;
        // Recover the harness transcript after ordinary analysis. Other
        // programs still cannot import it as a single TypeScript file or
        // acquire its isolated declarations as globals.
        const baseline =
          !scope &&
          model.syntaxFailures.has(item.path) &&
          recoverCompilerBaseline(file.path, file.text);
        if (baseline)
          result = {
            ...baseline,
            data: {
              ...(result.data as Record<string, Json> | undefined),
              ...(baseline.data as Record<string, Json>),
            },
          };
        else {
          const local = syntaxFailure(file.path, file.text);
          if (
            local &&
            diagnosticSet(local.diagnostics) ===
              diagnosticSet(result.diagnostics)
          )
            result = { ...result, failureKind: "content" };
        }
      }
      return result === item.result ? item : { path: item.path, result };
    };
    if (streaming && emittedOrder.length) {
      let index = 0;
      streaming.reviseEmitted((item) => {
        let result = item.result;
        const order = emittedOrder[index]!;
        for (const retracted of retractions)
          if (order < retracted.before)
            result =
              item.path === retracted.path
                ? failed(retracted.message)
                : retracted.redecide(result);
        index++;
        const revised = finish(
          result === item.result ? item : { path: item.path, result },
        );
        return revised;
      });
    }
    return results.map(finish);
  };
  return { run, close };
}
