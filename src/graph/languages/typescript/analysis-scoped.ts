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
import { dropTouching } from "./added-types.js";
import { toVirtual, type ProjectGroup, type ProjectModel } from "./project.js";
import { assumedReaches, reachText, sameNames } from "./assumption-reach.js";
import { assumes, namesRecorded } from "./reaching-names.js";
import {
  analysing,
  comparing,
  describing,
  loadedCharacters,
  worthUpTo,
} from "./scoped-cost.js";
import { compilerLimited } from "./stored-summary.js";
import { freshNames } from "./rename.js";
import {
  checkerSurface,
  moveTargets,
  outsideDependentsSurface,
  rekeyKept,
  sameOutsideBodies,
  syntacticSurface,
  receiverSurface,
  scannedSurface,
  wholeFileSurface,
  surfaceSource,
} from "./scoped.js";
import { containedEdit } from "./scoped-contained.js";
import { parsedWithinLimit } from "./nesting-limit.js";
import { reproducedJavaScriptFailure } from "./syntax-retry.js";
import { receiverStatistics } from "./receiver-arms-walk.js";
import {
  type AnalyzeContext,
  groupName,
  MODULE_VERSION,
  moduleKindOf,
  resultProgram,
  statistics,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import { failed } from "./analysis-results.js";
import { PROGRAM_REFUSAL } from "./project-host.js";
import {
  declaresGlobalsOtherwise,
  dependentFiles,
} from "./analysis-workspace.js";
import { count } from "../../work.js";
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
    flowLimited?: boolean;
    byProject?: Record<string, { flowLimited?: boolean }>;
  };
  return (
    result.status !== "failed" &&
    data.analyzer === MODULE_VERSION &&
    data.compilerBaseline === undefined &&
    !data.flowLimited &&
    // A limit in just one of several tied projects is stored per project.
    !(
      data.byProject && Object.values(data.byProject).some((v) => v.flowLimited)
    ) &&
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
/**
 * Whether this file's receiver walks in `project` may have read a file of
 * `paths`: its recorded reads (receiver-arms-walk.ts) name one, or it walked
 * there with no record of what it read (a store from before the record).
 */
export function walkMayRead(
  result: ParseResult,
  project: string,
  paths: ReadonlySet<string>,
): boolean {
  const data = result.data as
    | {
        receiverReads?: string[];
        byProject?: Record<string, { receiverReads?: string[] }>;
      }
    | undefined;
  const reads =
    data?.byProject?.[project]?.receiverReads ?? data?.receiverReads;
  return !reads || reads.some((read) => paths.has(read));
}
/** The owning programs whose extraction walked a receiver in this file. */
export const receiverWalkProjects = (result: ParseResult): string[] =>
  projectsWith(result, "receiverWalk");
/** Those whose extraction looked object producers up in this file. */
const lookupProjects = (result: ParseResult): string[] =>
  projectsWith(result, "objectProducers");
function projectsWith(
  result: ParseResult,
  mark: "receiverWalk" | "objectProducers",
): string[] {
  type Marks = { receiverWalk?: true; objectProducers?: true };
  const data = result.data as
    | (Marks & {
        project?: string | null;
        inferredProgram?: string;
        projects?: (string | null)[];
        byProject?: Record<string, Marks>;
      })
    | undefined;
  if (data?.[mark])
    return data.projects
      ? data.projects.map((project) => project ?? "(inferred)")
      : [resultProgram(data)];
  return Object.keys(data?.byProject ?? {}).filter(
    (project) => data?.byProject?.[project]?.[mark],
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
      /** The edit changed what the files that can see it read: they are
       * extracted with it (`scopedAnalysis`). `scanned`: also what a
       * receiver walk may newly find in it from any file. */
      dependents?: { scanned: boolean };
      /** `dependents` for a second attempt, where the first finds that the
       * edit changed what they read after all (`OTHERS_READ_IT`). */
      otherwise?: { scanned: boolean };
      /** Whether no program that loads the file can read it otherwise. */
      contained?: () => boolean;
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
  // A retried failure's current record only awaits this analysis: its
  // stored one says which programs asked for it.
  const recorded = [...files, ...retried];
  const failedInPrograms = recorded.filter(
    (file) =>
      (file.result.status === "failed" || recoveredBaseline(file.result)) &&
      inLoadingProgram(file),
  );
  if (failedInPrograms.some((file) => !quiet(file.path)))
    return declined("a loading program reads a failed file");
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
  // An edit of the surface (an added export, a changed signature) is read
  // by the files that can see the module; what every other file reads of
  // it must be the same, and those files are extracted with it.
  let dependents = false;
  /** Only what is inside function bodies changed. */
  let inside = false;
  if (
    !hooks.trustSurface &&
    before !== undefined &&
    before !== syntacticSurface(path, current.text, currentSource) &&
    sameOutsideBodies(
      path,
      { text: previous.text, parsed: previousSource },
      { text: current.text, parsed: currentSource },
    )
  )
    inside = true;
  else if (
    !hooks.trustSurface &&
    (before === undefined ||
      before !== syntacticSurface(path, current.text, currentSource))
  ) {
    const outside =
      before === undefined
        ? undefined
        : outsideDependentsSurface(path, previous.text, previousSource);
    if (
      outside === undefined ||
      outside !== outsideDependentsSurface(path, current.text, currentSource)
    )
      return declined("syntactic surface");
    // A global it declares, before or after, reaches files that do not
    // import it (the program walk checks the files that can see it).
    if (
      declaresGlobalsOtherwise(previousSource) ||
      declaresGlobalsOtherwise(currentSource)
    )
      return declined("a dependent declares beyond itself");
    dependents = true;
  }
  // C-41 walks references in other files, even in statements the
  // syntactic surface omits. Another file's walk depends on the edited
  // file's tokens only if it read the edited file: its recorded reads
  // name every file whose syntax it read (receiver-arms-walk.ts). A walk
  // that read only other files comes out as before, since none of them
  // changed.
  const sharedReceiverPrograms = new Set<string>();
  const readers = new Set<string>();
  const own = new Set([path]);
  if (!hooks.trustSurface)
    for (const file of files) {
      if (file.path === path) continue;
      for (const project of receiverWalkProjects(file.result))
        if (loaders.has(project)) {
          sharedReceiverPrograms.add(project);
          if (walkMayRead(file.result, project, own)) readers.add(file.path);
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
  // An object-producer lookup follows values from any file, imported or not.
  const lookups = new Set(
    inside || dependents
      ? files
          .filter(
            (file) =>
              file.path !== path &&
              lookupProjects(file.result).some((project) =>
                loaders.has(project),
              ),
          )
          .map((file) => file.path)
      : [],
  );
  const scanned = () =>
    scannedSurface(path, previous.text, previousSource) !==
    scannedSurface(path, current.text, currentSource);
  return {
    path,
    previous,
    retried,
    sharedReceiverPrograms,
    sameSyntax,
    outside,
    walkers: new Set([...(walkers ?? []), ...lookups]),
    ...(dependents && { dependents: { scanned: scanned() } }),
    // Where the checker tells other files something else after all.
    ...(!dependents && { otherwise: { scanned: false } }),
    // Only positions moved, or no other file can read what changed.
    // An assumption can reach a file by a name it writes, in a body too.
    contained: () =>
      !dependents &&
      outside.length === 0 &&
      (sameSyntax() ||
        (containedEdit(previousSource, currentSource) &&
          sameNames(
            previousSource,
            currentSource,
            namesRecorded(previous, files),
          ))),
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
    if (invalid(result) && reproducedJavaScriptFailure(old)) {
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
const CHECKER_SURFACE = "checker surface";
const DECLARATIONS_MOVED = "declarations moved";
const ASSUMPTION = "a loading program's assumption";
const OTHER_NAME = "a loading program knows the file by another name";
/** Why an attempt was declined that another with `dependents` may not be. */
export const OTHERS_READ_IT: ReadonlySet<string | undefined> = new Set([
  CHECKER_SURFACE,
  DECLARATIONS_MOVED,
]);
/** Why an attempt is not made: it could cost more than analysing all files. */
const TOO_MUCH = "more work than a full analysis";
/** What a file's record says of the programs that load it, which an edit that
 * is not analysed in full leaves as it is. */
function ofItsPrograms({ data }: ParseResult): { [key: string]: Json } {
  const { loadedBy, reachingNames, reachingLists, failedFilesDigest } =
    data as {
      [key: string]: Json | undefined;
    };
  return {
    loadedBy: loadedBy!,
    ...(reachingNames && { reachingNames }),
    ...(reachingLists && { reachingLists }),
    ...(failedFilesDigest && { failedFilesDigest }),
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
  dependents?: { scanned: boolean },
  contained: () => boolean = () => false,
): ScopedAnalysis | undefined {
  const { files, hooks, declined, quiet, buildModel, run } = attempt;
  const model = buildModel();
  if (model.omitted.size || model.failures.has(path))
    return declined("a failed config or project");
  // A retried failure must come out as before: the failure its broken
  // config or manifest gives (the full analysis's first results), or
  // TypeScript-only syntax in a JavaScript file, which its own text gives.
  // Such a file is left out of every program from the start, as the full
  // analysis leaves it out once its program has reported it.
  const again: AnalyzedFile[] = [];
  for (const old of retried) {
    const syntax = invalid(old.result) && reproducedJavaScriptFailure(old);
    if (syntax && model.failSyntax(old.path, syntax)) {
      again.push({ path: old.path, result: old.result });
      continue;
    }
    const message = model.failures.get(old.path);
    const result = message === undefined ? undefined : failed(message);
    if (!result || JSON.stringify(result) !== JSON.stringify(old.result))
      return declined("a retried failure");
    again.push({ path: old.path, result });
  }
  // Fresh names come from every text: the old text must give the same.
  const fresh = freshNames(
    files.map((file) => (file.path === path ? previous.text : file.text)),
  );
  if (JSON.stringify(fresh) !== JSON.stringify(model.fresh))
    return declined("fresh names");
  if (model.statedOtherwise(path, previous.text))
    return declined("what a build config states");
  // The compiler reads another text than the file's where names are renamed:
  // the same names must be, for the surfaces of the file's own texts to say
  // what it reads.
  const renamedBefore = model.renamesOf(path, previous.text);
  const text = files.find((file) => file.path === path)!.text;
  const renamedNow = model.renamesOf(path, text);
  if (renamedBefore.error ?? renamedNow.error)
    return declined("renamed for the compiler");
  if (renamedBefore.order !== renamedNow.order)
    return declined("other names renamed for the compiler");
  /** The model as it was with the file's previous text. */
  const earlierModel = {
    ...model,
    renames: new Map(model.renames).set(path, renamedBefore),
  };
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
  // The file's own projects first: their programs are there, a surface that
  // changed nearly always has there, and most files that see it are there.
  const inOrder = [
    ...(loaders as ProjectGroup[]).filter((group) => owners.includes(group)),
    ...(loaders as ProjectGroup[]).filter((group) => !owners.includes(group)),
  ];
  const loaded = loadedCharacters(files, loadedBy);
  const lengths = new Map(files.map((file) => [file.path, file.text.length]));
  const everything = analysing(
    files.reduce((characters, { text }) => characters + text.length, 0),
  );
  const most = worthUpTo(everything);
  // An edit that no program can read otherwise is compared in none.
  const compared =
    hooks.trustSurface || contained() ? 0 : comparing(loaded.values());
  /** Whether it costs too much with these files analysed again. */
  const tooMuch = (again: Iterable<string>) => {
    let characters = 0;
    for (const path of again) characters += lengths.get(path) ?? 0;
    return compared + analysing(characters) > most;
  };
  // Known without a program: the dependents would be asked for in vain.
  if (dependents && assumes(previous)) return declined(ASSUMPTION);
  if (tooMuch(walkers)) return declined(TOO_MUCH);
  /** Whether a program knows the edited file by another name than its own:
   * what sees it by that name is not followed. */
  const namedOtherwise = (group: ProjectGroup, program: ts.Program) =>
    !!group.options.preserveSymlinks &&
    program
      .getSourceFiles()
      .some(
        ({ fileName }) =>
          fileName !== toVirtual(path) &&
          model.realName(group, fileName) === toVirtual(path),
      );
  // Files extracted with the edited one: the walkers, and after an edit of
  // its surface every file that can see it in a loading program.
  const also = new Set(walkers);
  if (dependents) {
    const virtual = toVirtual(path);
    const known = new Set(files.map((file) => file.path));
    // Files that are not in the graph (a package's declarations that import
    // the edited file by a link) hold nothing to analyse again. Who sees the
    // edited file through them is among the dependents.
    const others = new Set<string>();
    for (const group of inOrder) {
      const host = model.host(group);
      const program = ts.createProgram({
        rootNames: group.roots,
        options: group.options,
        host,
        ...(group.references?.length
          ? { projectReferences: group.references }
          : {}),
      });
      if (group.added?.length) {
        program.getTypeChecker();
        if (dropTouching(group, program)) return declined("type packages");
      }
      // Without an assumption a program may resolve imports otherwise, so
      // other files could see the edited file there.
      if (assumedReaches(program, host, model).length)
        return declined(ASSUMPTION);
      if (namedOtherwise(group, program)) return declined(OTHER_NAME);
      const seeing = dependentFiles(program, new Set([virtual]), true);
      if (!seeing) return declined("a dependent declares beyond itself");
      for (const other of seeing)
        if (other !== path) (known.has(other) ? also : others).add(other);
      if (tooMuch(also)) return declined(TOO_MUCH);
    }
    const names = new Set(loadedBy);
    // A receiver walk in a file that cannot see the edited one still reads
    // it, or a file whose types follow it, where a program-wide scan finds a
    // write or a use there: extracted again too.
    const seeing = new Set([...also, ...others, path]);
    for (const file of files)
      if (
        !seeing.has(file.path) &&
        receiverWalkProjects(file.result).some(
          (project) =>
            names.has(project) &&
            (dependents.scanned || walkMayRead(file.result, project, seeing)),
        )
      )
        also.add(file.path);
  }
  if (tooMuch(also)) return declined(TOO_MUCH);
  const scope: Scope = {
    path,
    also,
    sessions: new Map(),
    broken: false,
  };
  // Failures the programs below find (a syntax error, a compiler
  // exception) other than a quiet failed file: then no scoped result.
  const failuresBefore = new Set(model.parseFailures.keys());
  const budgetCutsBefore = receiverStatistics.budgetCuts;
  const virtual = toVirtual(path);
  /** The characters that describe the file's types, in one program. */
  let described = 0;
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
    // After an edit of the surface, the files that read it through the
    // checker are extracted again: the program's files and the file's
    // module kind must still be the same.
    // The same program with the file's previous text.
    const earlier: ts.CompilerHost = {
      ...host,
      getSourceFile: (name, version, onError, create) =>
        // The host caches what it parsed, so the other files are the
        // same objects (never a program's project-reference redirect).
        name === virtual
          ? parsedWithinLimit(name, renamedBefore.text, version, true)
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
    let old: string | undefined;
    let next: string | undefined;
    if (!dependents)
      try {
        old = checkerSurface(before, before.getTypeChecker(), virtual);
        next = checkerSurface(now, now.getTypeChecker(), virtual);
      } catch {
        return "checker threw";
      }
    if (!dependents && (old === undefined || old !== next))
      return CHECKER_SURFACE;
    described = (old?.length ?? 0) + (next?.length ?? 0);
    if (
      moduleKindOf(before.getSourceFile(virtual)) !==
      moduleKindOf(now.getSourceFile(virtual))
    )
      return "module kind";
    // Which files the program's assumptions reach decides their links'
    // labels (assumption-reach.ts), and the edit can add an import.
    const reaches = assumedReaches(now, host, model);
    if (
      reachText(reaches) !==
      reachText(assumedReaches(before, host, earlierModel))
    )
      return "what an assumption reaches";
    return undefined;
  };
  // An edit no loading program can read otherwise (scoped-contained.ts), in
  // programs that stay within their source budget: with the same imports they
  // load the same files, and nothing is left to compare.
  const unread =
    contained() &&
    [...loaded.values()].every((own) => own <= model.programCharacters);
  if (unread) count("analyze.typescript.containedEdits");
  /** Why a program of `group` could read the edited file otherwise. */
  const changeIn = (group: ProjectGroup): string | undefined => {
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
    if (group.added?.length) {
      now.getTypeChecker();
      if (dropTouching(group, now)) return "type packages";
    }
    if (namedOtherwise(group, now)) return OTHER_NAME;
    const source = now.getSourceFile(virtual);
    if (outside.some((other) => now.getSourceFile(toVirtual(other))))
      return "a loading program loads a result it cannot stand on";
    const requested = model.requested(host);
    if (!source || [...requested].some((asked) => !quiet(asked)))
      return "a loading program";
    const changed = surfaceChange(now, host, roots, group);
    if (changed) return changed;
    // What is spent is spent: only where the rest costs more than everything.
    const left = compared + describing(described, inOrder.length);
    if (left > Math.max(most, everything)) return TOO_MUCH;
    return undefined;
  };
  const toCompare = hooks.trustSurface || unread ? [] : inOrder;
  // A type that changed shows in the file's own project: before others are
  // analysed for the files that go along.
  const ownRoots = new Set(owners.flatMap(({ roots }) => roots));
  if (
    !dependents &&
    toCompare.length &&
    [...also].some((other) => !ownRoots.has(toVirtual(other)))
  ) {
    const changed = changeIn(toCompare[0]!);
    if (changed) return declined(changed);
  }
  const analysed = run(model, scope);
  const item = analysed.find((entry) => entry.path === path);
  if (
    scope.broken ||
    owners.some((owner) => !scope.sessions.has(owner)) ||
    !item ||
    !complete(item.result)
  )
    return declined("edited file's own analysis");
  if (analysed.length !== 1 + also.size) return declined("a walker's analysis");
  // The files whose walks read the edited file, and its dependents,
  // extracted again: each complete, in the programs that own it as before
  // (the loading programs' files are the same, checked below).
  const walked: AnalyzedFile[] = [];
  const analysedAt = new Map(analysed.map((entry) => [entry.path, entry]));
  const storedAt = new Map(files.map((file) => [file.path, file.result]));
  for (const walker of also) {
    const again = analysedAt.get(walker);
    const before = storedAt.get(walker);
    if (!again || !before || !complete(again.result))
      return declined("a walker's analysis");
    walked.push({
      path: walker,
      result: {
        ...again.result,
        data: {
          ...(again.result.data as { [key: string]: Json }),
          ...ofItsPrograms(before),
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
  // Walkers extracted again share the argument: none of their walks may
  // have reached the budget either.
  if (
    receiverStatistics.budgetCuts !== budgetCutsBefore &&
    (also.size > 0 ||
      receiverWalkProjects(item.result).some((project) =>
        sharedReceiverPrograms?.has(project),
      ))
  )
    return declined("shared receiver walks reached the step budget");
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
  for (const group of toCompare) {
    const changed = changeIn(group);
    if (changed) return declined(changed);
  }
  for (const failure of model.parseFailures.keys())
    if (!failuresBefore.has(failure) && !quiet(failure))
      return declined("new failures");
  // Declarations of the file may have moved: other files' target
  // facts follow them (the store's IDs are identity and ordinal).
  const kept = rekeyKept(previous.result.symbols, item.result.symbols);
  const keys = kept.lost && dependents ? undefined : kept.keys;
  // Declarations that do not pair (an added export): only the files that
  // can see the edited file, all extracted again, can have targets in it.
  // Any other file whose links name it (by its recorded paths, as
  // `named` finds them) would keep a target the edit may have removed.
  if (!keys && dependents) {
    const named = JSON.stringify(path);
    for (const file of files) {
      if (file.path === path || also.has(file.path)) continue;
      const recorded = (file.result.data as { linkPaths?: unknown } | undefined)
        ?.linkPaths;
      if (
        Array.isArray(recorded)
          ? recorded.includes(path)
          : JSON.stringify(file.result.links).includes(named)
      )
        return declined("declarations do not pair");
    }
  }
  const moved: AnalyzedFile[] = [];
  // Only a file whose facts name the edited file can have one to move, and
  // none has one when no key moved (an edit inside the file's bodies).
  const moving =
    keys !== undefined &&
    (kept.lost || [...keys].some(([from, to]) => from !== to));
  const namers = moving
    ? attempt.named
      ? attempt.named.records(path)
      : files
    : [];
  // Not read (light input): the keys of today's declarations never move
  // (kind, identity and ordinal), so the full analysis takes this case.
  if (namers === undefined) return declined(DECLARATIONS_MOVED);
  for (const file of namers ?? []) {
    if (file.path === path || also.has(file.path)) continue;
    const next = moveTargets(file.result, path, keys!);
    // It names a declaration that is gone.
    if (!next) return declined(DECLARATIONS_MOVED);
    if (next !== file.result) moved.push({ path: file.path, result: next });
  }
  const result: ParseResult = {
    ...item.result,
    data: {
      ...(item.result.data as { [key: string]: Json }),
      ...ofItsPrograms(previous.result),
    },
  };
  statistics.scoped++;
  count("analyze.typescript.scopedExtracted", 1 + also.size);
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
