// SPDX-License-Identifier: MIT
// The scoped re-index (C-38): when only one file was edited and nothing
// another file's analysis reads of it changed, only that file is extracted.
import ts from "typescript";
import type {
  AnalyzedFile,
  GraphFile,
  Json,
  ParseResult,
  ScopedAnalysis,
} from "../../types.js";
import { producerStatistics } from "./object-producers.js";
import {
  fromVirtual,
  toVirtual,
  type ProjectGroup,
  type ProjectModel,
} from "./project.js";
import { neutralizeAssumed } from "./untrusted.js";
import { compilerLimited, taintLimited } from "./stored-summary.js";
import { freshNames } from "./rename.js";
import {
  checkerSurface,
  moveTargets,
  rekey,
  syntacticSurface,
  receiverSurface,
  wholeFileSurface,
  surfaceSource,
} from "./scoped.js";
import { parsedWithinLimit } from "./nesting-limit.js";
import { reproducesJavaScriptFailure } from "./syntax-retry.js";
import { receiverStatistics } from "./receiver-arms-walk.js";
import {
  type AnalyzeContext,
  groupName,
  MODULE_VERSION,
  moduleKindOf,
  resultProgram,
  sharedBudgetQueries,
  statistics,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import { failed } from "./analysis-results.js";
import { PROGRAM_REFUSAL } from "./project-host.js";
import type { Scope } from "./analysis-session.js";

/** What a scoped attempt reads of the analysis it is part of. */
export interface ScopedAttempt {
  readonly context: AnalyzeContext;
  readonly files: readonly GraphFile[];
  readonly hooks: TypeScriptModuleOptions;
  /** No previous index: nothing to stand on. */
  readonly firstIndex: boolean;
  /** Counts why a scoped analysis was not used. */
  readonly declined: (reason: string) => undefined;
  /** A failed file a loading program may read (see `analyze`). */
  readonly quiet: (path: string) => boolean;
  readonly buildModel: () => ProjectModel;
  readonly run: (model: ProjectModel, scope: Scope) => AnalyzedFile[];
  /**
   * The files whose stored record names a path (light input: `files`
   * holds no links). Absent, every file in `files`.
   */
  readonly named?: Named;
}

/** The files whose stored record names an asked path (module.ts). */
export interface Named {
  /** Their complete records, when read: for a path `quiet` may read
   * links for (a failed one, or an edited one that no longer parses). */
  records(path: string): readonly GraphFile[] | undefined;
}

/**
 * A stored result a scoped analysis can stand on: analysed by this
 * version, not failed, and without a compiler limit (whose answers
 * depend on what was asked before).
 */
export function complete(result: ParseResult): boolean {
  const data = (result.data ?? {}) as {
    analyzer?: unknown;
    compilerBaseline?: unknown;
  };
  return (
    result.status !== "failed" &&
    data.analyzer === MODULE_VERSION &&
    data.compilerBaseline === undefined &&
    !result.diagnostics.some((item) =>
      /exhausted its stack|overflowed/.test(item.message),
    ) &&
    !compilerLimited(result)
  );
}
/** A complete stored result with the programs that loaded it. */
export function stored(result: ParseResult): boolean {
  return (
    complete(result) &&
    Array.isArray((result.data as { loadedBy?: unknown }).loadedBy)
  );
}
/** A failure for the file's own syntax errors (stored as invalid code). */
export function invalid(result: ParseResult): boolean {
  return (
    result.status === "failed" &&
    (result.data as { analyzer?: unknown; invalid?: unknown } | undefined)
      ?.analyzer === MODULE_VERSION &&
    (result.data as { invalid?: unknown }).invalid === true
  );
}
/**
 * A file that failed for its own syntax errors, recovered as a compiler
 * test transcript (compiler-baseline.ts). The recovery reads only the
 * file's text, so the same text gives the same result, and no program
 * loads the file: it stands as an invalid file does.
 */
export function recoveredBaseline(result: ParseResult): boolean {
  const data = result.data as
    | { analyzer?: unknown; invalid?: unknown; compilerBaseline?: unknown }
    | undefined;
  return (
    data?.analyzer === MODULE_VERSION &&
    data.invalid === true &&
    data.compilerBaseline !== undefined
  );
}
export { taintLimited };
/**
 * Whether this file's receiver walks in `project` may have read the file at
 * `path`: its recorded reads (receiver-arms-walk.ts) name it, or it walked
 * there with no record of what it read (a store from before the record).
 */
export function walkMayRead(
  result: ParseResult,
  project: string,
  path: string,
): boolean {
  const data = result.data as
    | {
        receiverReads?: string[];
        byProject?: Record<string, { receiverReads?: string[] }>;
      }
    | undefined;
  const reads =
    data?.byProject?.[project]?.receiverReads ?? data?.receiverReads;
  return !reads || reads.includes(path);
}
/** The owning programs whose extraction walked a receiver in this file. */
export function receiverWalkProjects(result: ParseResult): string[] {
  const data = result.data as
    | {
        receiverWalk?: true;
        project?: string | null;
        inferredProgram?: string;
        projects?: (string | null)[];
        byProject?: Record<string, { receiverWalk?: true }>;
      }
    | undefined;
  if (data?.receiverWalk)
    return data.projects
      ? data.projects.map((project) => project ?? "(inferred)")
      : [resultProgram(data)];
  return Object.keys(data?.byProject ?? {}).filter(
    (project) => data?.byProject?.[project]?.receiverWalk,
  );
}
/**
 * One edited file whose old and new syntactic surfaces match, with a
 * complete stored result: the only case a scoped analysis is tried for.
 * Another file's stored result it cannot stand on (a failure a sync keeps,
 * a compiler limit) is `outside`: allowed only where no program that loads
 * the edited file loads it too (`scopedAnalysis`).
 */
export function scopedCandidate(attempt: ScopedAttempt):
  | {
      path: string;
      previous: GraphFile;
      retried: GraphFile[];
      /** Nothing but retried failures changed: see `retriedOnly`. */
      retriedOnly?: true;
      sharedReceiverPrograms?: ReadonlySet<string>;
      sameSyntax?: () => boolean;
      outside?: readonly string[];
      walkers?: ReadonlySet<string>;
    }
  | undefined {
  const { context, files, hooks, firstIndex, declined, quiet } = attempt;
  const previousFiles = context.previousFiles;
  if (firstIndex) {
    statistics.declined["no previous facts"] =
      (statistics.declined["no previous facts"] ?? 0) + 1;
    return undefined;
  }
  if (!previousFiles || context.changedContextFiles.length)
    return declined("no previous facts");
  // The core retries every failed file whose failure is not certified
  // as its content (a broken config, for one) on every index: such a
  // file with the same content as before is not an edit.
  const byHash = new Map(files.map((file) => [file.path, file.hash]));
  const retried = context.changedFiles
    .map((changed) => previousFiles.get(changed))
    .filter(
      (old): old is GraphFile =>
        old?.result.status === "failed" && old.hash === byHash.get(old.path),
    );
  const edited = context.changedFiles.filter(
    (changed) => !retried.some((old) => old.path === changed),
  );
  if (!edited.length && retried.length)
    return {
      path: "",
      previous: retried[0]!,
      retried,
      retriedOnly: true,
    };
  if (edited.length !== 1) return declined("not one edited file");
  const path = edited[0]!;
  const previous = previousFiles.get(path);
  if (!previous || !files.some((file) => file.path === path))
    return declined("no previous facts");
  // Structural judgements and dependence graph queries each share
  // memo entries and a program budget (C-47, C-52).
  if (
    JSON.stringify(previous.result.data)?.includes(
      '"sharedDependenceBudget":true',
    )
  )
    return declined("a shared dependence budget");
  // Another file may have failed for its own syntax errors (stored
  // as invalid code): the programs this analysis builds must then not
  // load it (checked there). Any other stored result it cannot stand on
  // (a failure a sync keeps, #926; a compiler limit) is kept as stored
  // only outside the programs that load the edited file: those are the
  // only programs this analysis runs, and nothing in the others changed
  // (`scopedAnalysis` checks each loading program's files).
  const unstandable = files.filter(
    (file) =>
      file.path !== path &&
      !retried.some((old) => old.path === file.path) &&
      !stored(file.result) &&
      !invalid(file.result) &&
      !recoveredBaseline(file.result),
  );
  const outside = unstandable.map((file) => file.path);
  if (
    !stored(previous.result) ||
    // The edited file itself was not renamed for the compiler (rename.ts).
    (previous.result.data as { renamedForCompiler?: unknown })
      .renamedForCompiler !== undefined ||
    (previous.result.data as { dynamicScopeOccurrences?: unknown })
      .dynamicScopeOccurrences !== undefined ||
    // Nor did it read the program's object producers (see run).
    JSON.stringify(previous.result.data).includes('"objectProducers":true') ||
    // Without the loading programs' check, nothing outside is allowed.
    (outside.length > 0 && hooks.trustSurface) ||
    // A program's refusal at its source budget depends on what else it
    // loaded, which the edit can change, and the refusing program is not
    // among the file's loaders: such a result blocks it wherever it is.
    unstandable.some((file) =>
      file.result.diagnostics.some((item) =>
        item.message.startsWith(PROGRAM_REFUSAL),
      ),
    )
  )
    return declined("a stored result it cannot stand on");
  const loaders = new Set(
    (previous.result.data as { loadedBy: string[] }).loadedBy,
  );
  const inLoadingProgram = (file: GraphFile): boolean =>
    (
      (file.result.data as { loadedBy?: string[] } | undefined)?.loadedBy ?? []
    ).some((name) => loaders.has(name));
  const failedInPrograms = files.filter(
    (file) =>
      (file.result.status === "failed" || recoveredBaseline(file.result)) &&
      inLoadingProgram(file),
  );
  if (failedInPrograms.some((file) => !quiet(file.path)))
    return declined("a loading program reads a failed file");
  if (
    taintLimited(previous.result) ||
    (failedInPrograms.length > 0 &&
      files.some((file) => inLoadingProgram(file) && taintLimited(file.result)))
  )
    return declined("a loading program reached a taint limit");
  const current = files.find((file) => file.path === path)!;
  // Each text parsed once for every surface below; past the nesting limit
  // before or after, the full analysis, where it fails at the limit.
  const previousSource = surfaceSource(path, previous.text);
  const currentSource = surfaceSource(path, current.text);
  if (!previousSource || !currentSource)
    return declined("past the nesting limit");
  let equalSyntax: boolean | undefined;
  const sameSyntax = () =>
    (equalSyntax ??=
      wholeFileSurface(path, previous.text, previousSource) ===
      wholeFileSurface(path, current.text, currentSource));
  const before = syntacticSurface(path, previous.text, previousSource);
  if (
    !hooks.trustSurface &&
    (before === undefined ||
      before !== syntacticSurface(path, current.text, currentSource))
  )
    return declined("syntactic surface");
  // C-52's walk charges syntax even for a quiet failure, so a body edit
  // could exhaust a walk that an unedited file depended on: the scoped
  // analysis requires the edited program's own walk to finish
  // (analysis-group.ts), and any other loading program that asks for a
  // failed file to have the same syntax (`scopedAnalysis`).
  // C-41 walks references in other files, even in statements the
  // syntactic surface omits. Another file's walk depends on the edited
  // file's tokens only if it read the edited file: its recorded reads
  // name every file whose syntax it read (receiver-arms-walk.ts). A walk
  // that read only other files comes out as before, since none of them
  // changed.
  const sharedReceiverPrograms = new Set<string>();
  const readers = new Set<string>();
  if (!hooks.trustSurface)
    for (const file of files) {
      if (file.path === path) continue;
      for (const project of receiverWalkProjects(file.result))
        if (loaders.has(project)) {
          sharedReceiverPrograms.add(project);
          if (walkMayRead(file.result, project, path)) readers.add(file.path);
        }
    }
  // With the edited file's tokens unchanged, a full analysis walks
  // exactly as before, and only the edited file's own walks, run alone
  // with fewer memo entries, can come out otherwise (`scopedAnalysis`).
  // When they changed, the files whose walks read it are extracted again
  // with it (`walkers`), as a full analysis would.
  const walkers =
    readers.size &&
    receiverSurface(path, previous.text, previousSource) !==
      receiverSurface(path, current.text, currentSource)
      ? readers
      : undefined;
  // A walker whose extraction read the program's object producers or a
  // shared dependence budget cannot be extracted alone (as the edited
  // file cannot, above): decided from its stored result, before any run.
  if (
    walkers &&
    files.some((file) => {
      if (!walkers.has(file.path)) return false;
      const data = JSON.stringify(file.result.data);
      return (
        data.includes('"objectProducers":true') ||
        data.includes('"sharedDependenceBudget":true')
      );
    })
  )
    return declined("receiver walk input");
  return {
    path,
    previous,
    retried,
    sharedReceiverPrograms,
    sameSyntax,
    outside,
    ...(walkers && { walkers }),
  };
}
/**
 * Nothing changed but failed files the core retries on every index
 * (a broken config's files): each comes out as its stored failure,
 * and every other stored result came from a complete analysis of the
 * same snapshot. Undefined when a retried failure would differ.
 */
export function retriedOnly(
  attempt: ScopedAttempt,
  retried: readonly GraphFile[],
): ScopedAnalysis | undefined {
  const { files, declined, buildModel } = attempt;
  // Every kept result must be one a cold index gives again: a compiler
  // limit, for one, may not recur, as for a scoped analysis. A failure
  // certified as content (its whole diagnostic set reproduced from the
  // file alone, as a tied config's merged failure is) recurs, and
  // nothing is extracted again here for it to change.
  const retriedPaths = new Set(retried.map((old) => old.path));
  if (
    files.some(
      (file) =>
        !retriedPaths.has(file.path) &&
        !stored(file.result) &&
        !invalid(file.result) &&
        !recoveredBaseline(file.result) &&
        !(
          file.result.status === "failed" &&
          file.result.failureKind === "content"
        ),
    )
  )
    return declined("a stored result it cannot stand on");
  let model: ReturnType<typeof buildModel> | undefined;
  const again: AnalyzedFile[] = [];
  for (const old of retried) {
    const { result } = old;
    if (invalid(result) && reproducesJavaScriptFailure(old)) {
      again.push({ path: old.path, result });
      continue;
    }
    const message = result.diagnostics[0]?.message;
    if (
      message === undefined ||
      JSON.stringify(result) !== JSON.stringify(failed(message))
    )
      return declined("a retried failure");
    model ??= buildModel();
    if (model.failures.get(old.path) !== message)
      return declined("a retried failure");
    again.push({ path: old.path, result });
  }
  statistics.reused++;
  return {
    files: again,
    resolutionFiles: again.map((entry) => entry.path),
  };
}
/**
 * Extracts only the edited file, in its own project, and keeps every
 * other stored result, when nothing another file's analysis reads of
 * it changed: its checker surface is the same before and after in
 * every program that loads it (scoped.ts). Undefined otherwise.
 */
export function scopedAnalysis(
  attempt: ScopedAttempt,
  path: string,
  previous: GraphFile,
  retried: readonly GraphFile[],
  sharedReceiverPrograms?: ReadonlySet<string>,
  sameSyntax = () => false,
  outside: readonly string[] = [],
  walkers: ReadonlySet<string> = new Set(),
): ScopedAnalysis | undefined {
  const { files, hooks, declined, quiet, buildModel, run } = attempt;
  const model = buildModel();
  if (model.omitted.size || model.failures.has(path))
    return declined("a failed config or project");
  // A retried failure must come out as before: the failure its broken
  // config or manifest gives (the full analysis's first results).
  const again: AnalyzedFile[] = [];
  for (const old of retried) {
    const message = model.failures.get(old.path);
    const result = message === undefined ? undefined : failed(message);
    if (!result || JSON.stringify(result) !== JSON.stringify(old.result))
      return declined("a retried failure");
    again.push({ path: old.path, result });
  }
  if (model.renames.has(path)) return declined("renamed for the compiler");
  // Fresh names come from every text: the old text must give the same.
  const fresh = freshNames(
    files.map((file) => (file.path === path ? previous.text : file.text)),
  );
  if (JSON.stringify(fresh) !== JSON.stringify(model.fresh))
    return declined("fresh names");
  const owners = model.groups.filter((group) =>
    group.roots.includes(toVirtual(path)),
  );
  if (!owners.length) return declined("no owning project");
  const byName = new Map<string, ProjectGroup | null>();
  for (const group of model.groups)
    byName.set(groupName(group), byName.has(groupName(group)) ? null : group);
  const loadedBy = (previous.result.data as { loadedBy: string[] }).loadedBy;
  const loaders = loadedBy.map((name) => byName.get(name));
  if (
    owners.some((owner) => !loadedBy.includes(groupName(owner))) ||
    loaders.some((group) => !group)
  )
    return declined("loading programs unknown");
  const scope: Scope = {
    path,
    also: walkers,
    sessions: new Map(),
    broken: false,
    sameSyntax,
  };
  // Failures the programs below find (a syntax error, a compiler
  // exception) other than a quiet failed file: then no scoped result.
  const failuresBefore = new Set(model.parseFailures.keys());
  const lookupsBefore = producerStatistics.lookups;
  const queriesBefore = sharedBudgetQueries();
  const budgetCutsBefore = receiverStatistics.budgetCuts;
  const neutralBefore = statistics.neutralPrograms;
  const analysed = run(model, scope);
  if (sharedBudgetQueries() !== queriesBefore)
    return declined("a shared dependence budget");
  // The edited file's lookups would fill the memo other files'
  // lookups read in a full analysis, and their answers can depend on
  // what was cached before (object-producers.ts).
  if (producerStatistics.lookups !== lookupsBefore)
    return declined("an object-producer lookup");
  const item = analysed.find((entry) => entry.path === path);
  if (
    scope.broken ||
    owners.some((owner) => !scope.sessions.has(owner)) ||
    !item ||
    !complete(item.result)
  )
    return declined("edited file's own analysis");
  if (analysed.length !== 1 + walkers.size)
    return declined("a walker's analysis");
  // The files whose walks read the edited file, extracted again: each
  // complete, in the programs that own it as before.
  const walked: AnalyzedFile[] = [];
  for (const walker of walkers) {
    const again = analysed.find((entry) => entry.path === walker);
    const before = files.find((file) => file.path === walker)?.result;
    if (!again || !before || !complete(again.result))
      return declined("a walker's analysis");
    const data = before.data as {
      loadedBy: string[];
      failedFilesDigest?: string;
    };
    walked.push({
      path: walker,
      result: {
        ...again.result,
        data: {
          ...(again.result.data as { [key: string]: Json }),
          loadedBy: data.loadedBy,
          ...(data.failedFilesDigest === undefined
            ? {}
            : { failedFilesDigest: data.failedFilesDigest }),
        },
      },
    });
  }
  // Receiver walks in one program share memo entries, and a cached entry
  // costs no steps, so only a walk's step budget depends on what other
  // files walked first (receiver-arms-walk.ts). Alone, this file's walks
  // cache no more than in a full analysis, so they take at least as many
  // steps: when none reached the budget, neither did they there, and
  // their answers are the same.
  // The program without an assumed workspace entry (analysis-group.ts)
  // walks the files that can see the entry with one cache too.
  // Walkers extracted again share the argument: none of their walks may
  // have reached the budget either.
  if (
    receiverStatistics.budgetCuts !== budgetCutsBefore &&
    (walkers.size > 0 ||
      statistics.neutralPrograms !== neutralBefore ||
      receiverWalkProjects(item.result).some((project) =>
        sharedReceiverPrograms?.has(project),
      ))
  )
    return declined("shared receiver walks reached the step budget");
  if (taintLimited(item.result))
    return declined("edited file reached a taint limit");
  // A body edit can bind a failed file anew (`await import("./fixture")`),
  // which other files may then depend on: the edited file names no failed
  // file its stored result did not.
  if (!sameSyntax()) {
    const before = JSON.stringify(previous.result.links);
    const after = JSON.stringify(item.result.links);
    for (const failure of model.parseFailures.keys()) {
      const named = JSON.stringify(failure);
      if (after.includes(named) && !before.includes(named))
        return declined("edited file names a failed file");
    }
  }
  const virtual = toVirtual(path);
  /**
   * Why `now`, a program over the current text, could read the edited file
   * otherwise than the same program over its previous text: other files,
   * another checker surface or module kind. Undefined when it cannot.
   */
  const surfaceChange = (
    now: ts.Program,
    host: ts.CompilerHost,
    roots: readonly string[],
    group: ProjectGroup,
  ): string | undefined => {
    // The same program with the file's previous text.
    const earlier: ts.CompilerHost = {
      ...host,
      getSourceFile: (name, version, onError, create) =>
        // The host caches what it parsed, so the other files are the
        // same objects (never a program's project-reference redirect).
        name === virtual
          ? parsedWithinLimit(name, previous.text, version, true)
          : host.getSourceFile(name, version, onError, create),
    };
    const before = ts.createProgram({
      rootNames: roots,
      options: group.options,
      host: earlier,
      oldProgram: now,
      ...(group.references?.length
        ? { projectReferences: group.references }
        : {}),
    });
    statistics.surfacePrograms += 2;
    // program-reader: loaded-by (scoped-readers.ts PROGRAM_READERS)
    const beforeFiles = before.getSourceFiles();
    const nowFiles = now.getSourceFiles();
    if (
      beforeFiles.length !== nowFiles.length ||
      beforeFiles.some(
        (file, index) => file.fileName !== nowFiles[index]?.fileName,
      )
    )
      return "a loading program changed files";
    // Not in the program at all (the program without a route that alone
    // brought it in): nothing there reads it.
    if (!now.getSourceFile(virtual)) return undefined;
    let old: string | undefined;
    let next: string | undefined;
    try {
      old = checkerSurface(before, before.getTypeChecker(), virtual);
      next = checkerSurface(now, now.getTypeChecker(), virtual);
    } catch {
      return "checker threw";
    }
    if (old === undefined || old !== next) return "checker surface";
    if (
      moduleKindOf(before.getSourceFile(virtual)) !==
      moduleKindOf(now.getSourceFile(virtual))
    )
      return "module kind";
    return undefined;
  };
  for (const group of hooks.trustSurface ? [] : (loaders as ProjectGroup[])) {
    const roots = group.roots;
    // An owning project's extraction program: its files are reused.
    const session = scope.sessions.get(group);
    const host = session?.host ?? model.host(group);
    const now = ts.createProgram({
      rootNames: roots,
      options: group.options,
      host,
      ...(session ? { oldProgram: session.program } : {}),
      ...(group.references?.length
        ? { projectReferences: group.references }
        : {}),
    });
    const source = now.getSourceFile(virtual);
    if (outside.some((other) => now.getSourceFile(toVirtual(other))))
      return declined("a loading program loads a result it cannot stand on");
    const requested = model.requested(host);
    if (
      !source ||
      [...requested].some((asked) => !quiet(asked)) ||
      (requested.size > 0 && !sameSyntax())
    )
      return declined("a loading program");
    const changed = surfaceChange(now, host, roots, group);
    if (changed) return declined(changed);
    if (sameSyntax()) continue;
    // The differential programs (analysis-group.ts) extract the files
    // again without an assumption, and they read the edited file there
    // too: what it declares must look the same there before and after.
    // - Without an assumed workspace route (C-46): the files that can see
    //   the entry, by their imports, references and global declarations,
    //   all in the syntactic surface (analysis-workspace.ts
    //   assumedDependents).
    // - Without the bundler assumption: every file, in the program whose
    //   free require/module names are renamed to undeclared ones
    //   (untrusted.ts); the scoped files run that differential themselves.
    // (analysis-group.ts also runs both together, checked here too.)
    const routed = [...(model.unbuiltEntries(host)?.values() ?? [])].some(
      (entry) => entry.assumed,
    );
    const neutralTexts = new Map<string, string>();
    // program-reader: renames (scoped-readers.ts PROGRAM_READERS)
    for (const file of now.getSourceFiles()) {
      const other = fromVirtual(file.fileName);
      const offsets =
        other === undefined ? [] : (model.renames.get(other)?.assumed ?? []);
      if (offsets.length)
        neutralTexts.set(
          other!,
          neutralizeAssumed(file.text, offsets, model.fresh.uncertain),
        );
    }
    const variants: [ReadonlyMap<string, string>, boolean, string][] = [];
    if (routed)
      variants.push([new Map(), true, "without an assumed workspace entry"]);
    if (neutralTexts.size)
      variants.push([neutralTexts, false, "without the bundler assumption"]);
    if (routed && neutralTexts.size)
      variants.push([neutralTexts, true, "without either assumption"]);
    // As the full analysis's differential programs do, each variant reuses
    // the loading program's parse (and binding) of every file whose text it
    // does not replace.
    const sharedSources = model.parsedFiles(host);
    for (const [texts, plainWorkspaceEntries, why] of variants) {
      const failures = new Map(model.parseFailures);
      const variantHost = model.host(group, {
        texts,
        sharedSources,
        failures,
        plainWorkspaceEntries,
      });
      const variantRoots = roots.filter((root) => !failures.has(root.slice(1)));
      const variant = ts.createProgram({
        rootNames: variantRoots,
        options: group.options,
        host: variantHost,
        ...(group.references?.length
          ? { projectReferences: group.references }
          : {}),
      });
      const variantChanged = surfaceChange(
        variant,
        variantHost,
        variantRoots,
        group,
      );
      if (variantChanged) return declined(`${variantChanged} ${why}`);
    }
  }
  for (const failure of model.parseFailures.keys())
    if (!failuresBefore.has(failure) && !quiet(failure))
      return declined("new failures");
  // Declarations of the file may have moved: other files' target
  // facts follow them (the store's IDs are identity and ordinal).
  const keys = rekey(previous.result.symbols, item.result.symbols);
  if (!keys && !hooks.trustSurface) return declined("declarations do not pair");
  const moved: AnalyzedFile[] = [];
  // Only a file whose facts name the edited file can have one to move, and
  // none has one when no key moved (an edit inside the file's bodies).
  const moving =
    keys !== undefined && [...keys].some(([from, to]) => from !== to);
  const namers = moving
    ? attempt.named
      ? attempt.named.records(path)
      : files
    : [];
  // Not read (light input): the keys of today's declarations never move
  // (kind, identity and ordinal), so the full analysis takes this case.
  if (namers === undefined) return declined("declarations moved");
  for (const file of namers ?? []) {
    if (file.path === path || walkers.has(file.path)) continue;
    const next = moveTargets(file.result, path, keys!);
    if (!next) return declined("unknown target key");
    if (next !== file.result) moved.push({ path: file.path, result: next });
  }
  const digest = (previous.result.data as { failedFilesDigest?: string })
    .failedFilesDigest;
  const result: ParseResult = {
    ...item.result,
    data: {
      ...(item.result.data as { [key: string]: Json }),
      loadedBy,
      ...(digest === undefined ? {} : { failedFilesDigest: digest }),
    },
  };
  statistics.scoped++;
  return {
    files: [{ path, result }, ...walked, ...moved, ...again],
    resolutionFiles: [
      path,
      ...walked.map((entry) => entry.path),
      ...moved.map((entry) => entry.path),
      ...again.map((entry) => entry.path),
    ],
  };
}
