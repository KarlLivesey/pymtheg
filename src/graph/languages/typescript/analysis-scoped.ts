// SPDX-License-Identifier: MIT
// The scoped re-index (C-38): when only one file was edited and nothing
// another file's analysis reads of it changed, only that file is extracted.
import { changedBodies, type ChangedBodies } from "./function-bodies.js";
import { changedItems, type ChangedItems } from "./looked-changes.js";
import { writesOtherMembers } from "./open-writes.js";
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
import { sameNames } from "./assumption-reach.js";
import {
  CHECKER_SURFACE,
  namedOtherwise,
  OTHER_NAME,
  comparedTogether,
  compareTogether,
  programComparison,
  type ComparedEdit,
  type Comparison,
} from "./scoped-compare.js";
import { compareInWorkers } from "./scoped-workers.js";
import type { StartedWorker } from "./started-worker.js";
import { namesRecorded } from "./reaching-names.js";
import {
  analysing,
  comparing,
  describable,
  loadedCharacters,
  worthUpTo,
} from "./scoped-cost.js";
import { compilerLimited } from "./stored-summary.js";
import { freshNames } from "./rename.js";
import {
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
import { unseenByText } from "./scoped-unseen.js";
import { reproducedJavaScriptFailure } from "./syntax-retry.js";
import { receiverStatistics } from "./receiver-arms-walk.js";
import {
  type AnalyzeContext,
  COMPILER_FAILURE,
  groupName,
  MODULE_VERSION,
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
import type { Scope, Session } from "./analysis-session.js";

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
  /** How many processes a full analysis would run; 0: this one. */
  readonly workers: (model: ProjectModel) => number;
  /** Worker processes that run, for the next attempt or the full analysis. */
  readonly started: StartedWorker[];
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
 * Whether this file's receiver walks in `project`
 * may have read a file of `paths`: its recorded reads name one, or there is no
 * record of them. With `bodies`, the only ones that changed there: one of
 * them, or the whole file, as where it is not said what was read.
 */
export function mayRead(
  result: ParseResult,
  project: string,
  paths: ReadonlySet<string>,
  bodies?: ChangedBodies,
): boolean {
  type Reads = {
    followedInto?: string[];
    followedBodies?: (number[] | null)[];
    followedNames?: string[][];
  };
  const data = result.data as
    | (Reads & { byProject?: Record<string, Reads> })
    | undefined;
  const own = data?.byProject?.[project];
  const reads = own?.followedInto ?? data?.followedInto,
    within = own?.followedBodies ?? data?.followedBodies,
    names = own?.followedNames ?? data?.followedNames;
  const touched = (at: number): boolean => {
    const numbers = within?.[at];
    if (!bodies || !numbers || !names) return true;
    return (
      numbers.some((body) => bodies.numbers.has(body)) ||
      names[at]!.some((name) => bodies.names.has(name))
    );
  };
  return !reads || reads.some((read, at) => paths.has(read) && touched(at));
}
/** The same for its lookups of object producers: with `items`, all that
 * changed there of what one can rest on (looked-changes.ts). */
export function mayLook(
  result: ParseResult,
  project: string,
  paths: ReadonlySet<string>,
  items?: ChangedItems,
): boolean {
  type Looks = {
    lookedInto?: string[];
    lookedFor?: [body: number, ...items: string[]][][];
  };
  const data = result.data as
    | (Looks & { byProject?: Record<string, Looks> })
    | undefined;
  const own = data?.byProject?.[project];
  const into = own?.lookedInto ?? data?.lookedInto,
    looked = own?.lookedFor ?? data?.lookedFor;
  if (!into || !looked) return true;
  return into.some(
    (read, at) =>
      paths.has(read) &&
      (!items ||
        looked[at]!.some(([body, ...of]) => {
          const changed = items.get(body);
          return !!changed && of.some((item) => changed.has(item));
        })),
  );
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
  // file's tokens only if it read the edited file, there: its recorded reads
  // name every file whose syntax it read, with the function bodies
  // (receiver-arms-walk.ts). A walk
  // that read only other files comes out as before, since none of them
  // changed.
  const sharedReceiverPrograms = new Set<string>();
  const readers = new Set<string>();
  const own = new Set([path]);
  // What is outside is compared first: a body's number means the same one only
  // where nothing there changed. Else each file that read this one counts.
  // A write that is new or gone can be of any member, and what a JavaScript
  // body assigns to `this` or a function declares a member.
  const scanned =
    (inside || dependents) &&
    scannedSurface(path, previous.text, previousSource) !==
      scannedSurface(path, current.text, currentSource);
  const bodies =
    dependents || scanned || currentSource.flags & ts.NodeFlags.JavaScriptFile
      ? undefined
      : changedBodies(previousSource, currentSource);
  // Asked of every edit: the surface leaves out what changes no type and still
  // counts for a lookup, as `async` in a body. Where it is the same, what is
  // outside is too.
  const items =
    dependents || scanned || (inside && !bodies)
      ? undefined
      : changedItems(
          previousSource,
          currentSource,
          sameSyntax() ? new Set() : bodies?.numbers,
        );
  if (!hooks.trustSurface)
    for (const file of files) {
      if (file.path === path) continue;
      for (const project of receiverWalkProjects(file.result))
        if (loaders.has(project)) {
          sharedReceiverPrograms.add(project);
          if (mayRead(file.result, project, own, bodies))
            readers.add(file.path);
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
  // An object-producer lookup follows values from any file, imported or not:
  // those that read this one, or may newly find a write in it.
  const lookups = new Set(
    !hooks.trustSurface
      ? files
          .filter(
            (file) =>
              file.path !== path &&
              lookupProjects(file.result).some(
                (project) =>
                  loaders.has(project) &&
                  (scanned || mayLook(file.result, project, own, items)),
              ),
          )
          .map((file) => file.path)
      : [],
  );
  return {
    path,
    previous,
    retried,
    sharedReceiverPrograms,
    sameSyntax,
    outside,
    walkers: new Set([...(walkers ?? []), ...lookups]),
    ...(dependents && { dependents: { scanned } }),
    // Where the checker tells other files something else after all.
    ...(!dependents && { otherwise: { scanned } }),
    // Only positions moved, or no other file can read what changed.
    // An assumption can reach a file by a name it writes, in a body too.
    contained: () =>
      !dependents &&
      outside.length === 0 &&
      (sameSyntax() ||
        (unseenByText(previousSource, currentSource) &&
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
    if (
      compilerThrew(old) ||
      (invalid(result) && reproducedJavaScriptFailure(old))
    ) {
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
 * The message of a stored failure where the compiler threw on what it read
 * (an assertion of its own), so throws again as long as it reads the same.
 * Running out of stack or memory is no such failure.
 */
const compilerThrew = ({ result }: GraphFile): string | undefined => {
  const message = result.diagnostics[0]?.message;
  return message?.startsWith(`${COMPILER_FAILURE}: Debug Failure`) &&
    JSON.stringify(result) === JSON.stringify(failed(message))
    ? message
    : undefined;
};
const BEYOND_ITSELF = "a dependent declares beyond itself";
const DECLARATIONS_MOVED = "declarations moved";
/** Its writes can be of other members: every lookup is made again. */
export const OTHER_MEMBERS = "an open write can be of other members";
/** Why an attempt was declined that another with `dependents` may not be. */
export const OTHERS_READ_IT: ReadonlySet<string | undefined> = new Set([
  CHECKER_SURFACE,
  DECLARATIONS_MOVED,
  OTHER_MEMBERS,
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
/** Whether a file declares a global from inside a module. */
const declaresGlobal = ({ path, text }: GraphFile): boolean =>
  /\bglobal\b/.test(text) &&
  ts
    .createSourceFile(path, text, ts.ScriptTarget.Latest)
    .statements.some(
      (statement) =>
        ts.isModuleDeclaration(statement) &&
        !!(statement.flags & ts.NodeFlags.GlobalAugmentation),
    );

/**
 * Why an edit that other files see will be refused, as far as the stored
 * records tell without a model: a file that sees the edited one, by the paths
 * its links name, declares globals, or together they are too much to analyse
 * again. What this misses the programs find (`dependentFiles`), later.
 */
function refusedByRecords(
  files: readonly GraphFile[],
  path: string,
  loadedBy: readonly string[],
): string | undefined {
  type Recorded = { linkPaths?: string[]; loadedBy?: string[] };
  const importers = new Map<string, GraphFile[]>();
  let everything = 0;
  for (const file of files) {
    everything += file.text.length;
    const { linkPaths = [], loadedBy: programs = [] } = (file.result.data ??
      {}) as Recorded;
    if (!programs.some((name) => loadedBy.includes(name))) continue;
    for (const to of linkPaths) {
      const known = importers.get(to);
      if (known) known.push(file);
      else importers.set(to, [file]);
    }
  }
  const reached = new Set<string>([path]);
  let characters = 0;
  for (const at of reached)
    for (const file of importers.get(at) ?? []) {
      if (reached.has(file.path)) continue;
      reached.add(file.path);
      characters += file.text.length;
      if (declaresGlobal(file)) return BEYOND_ITSELF;
    }
  return analysing(characters) > worthUpTo(analysing(everything))
    ? TOO_MUCH
    : undefined;
}
/**
 * Extracts only the edited file, in its own project, and keeps every
 * other stored result, when nothing another file's analysis reads of
 * it changed: its checker surface is the same before and after in
 * every program that loads it (scoped.ts). Undefined otherwise.
 */
export async function scopedAnalysis(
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
): Promise<ScopedAnalysis | undefined> {
  const { context, files, hooks, declined, quiet, buildModel, run } = attempt;
  const loadedBy = (previous.result.data as { loadedBy: string[] }).loadedBy;
  const refused = dependents && refusedByRecords(files, path, loadedBy);
  if (refused) return declined(refused);
  const model = buildModel();
  if (model.omitted.size || model.failures.has(path))
    return declined("a failed config or project");
  // A retried failure must come out as before: the failure its broken
  // config or manifest gives (the full analysis's first results), or
  // TypeScript-only syntax in a JavaScript file, which its own text gives.
  // Such a file is left out of every program from the start, as the full
  // analysis leaves it out once its program has reported it. So is one the
  // compiler threw on: where other files read the same of the edited one as
  // before (else this analysis is given up, or has `dependents`), so does
  // the compiler in that one's programs. Which those are is not recorded: they
  // were built without it, so without what only it imports.
  const again: AnalyzedFile[] = [];
  for (const old of retried) {
    const threw = compilerThrew(old);
    if (threw) {
      if (dependents) return declined("a retried failure");
      model.parseFailures.set(old.path, threw);
      again.push({ path: old.path, result: old.result });
      continue;
    }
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
  const owners = model.groups.filter((group) =>
    group.roots.includes(toVirtual(path)),
  );
  if (!owners.length) return declined("no owning project");
  const byName = new Map<string, ProjectGroup | null>();
  for (const group of model.groups)
    byName.set(groupName(group), byName.has(groupName(group)) ? null : group);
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
  const sizeOf = (group: ProjectGroup) => loaded.get(groupName(group))!;
  // An edit that no program can read otherwise is compared in none.
  const inNone = !!hooks.trustSurface || contained();
  const runs =
    dependents || inNone
      ? inOrder.map((group) => [group])
      : comparedTogether(model, inOrder);
  /** What each run loads, by its largest: one put together is built once for
   * that and once to be compared, and holds what the others load too. */
  const loadedIn = (runs: readonly (readonly ProjectGroup[])[]) =>
    runs.flatMap((run) => {
      const largest = Math.max(...run.map(sizeOf));
      return run.length > 1 ? [largest, largest, largest] : [largest];
    });
  const compared = inNone ? 0 : comparing(loadedIn(runs));
  /** Whether it costs too much with these files analysed again. */
  const tooMuch = (again: Iterable<string>) => {
    let characters = 0;
    for (const path of again) characters += lengths.get(path) ?? 0;
    return compared + analysing(characters) > most;
  };
  if (tooMuch(walkers)) return declined(TOO_MUCH);
  // Files extracted with the edited one: the walkers, and after an edit of
  // its surface every file that can see it in a loading program.
  const also = new Set(walkers);
  if (dependents) {
    const virtual = toVirtual(path);
    const known = new Set(files.map((file) => file.path));
    // With files that are not in the graph (a package's declarations that
    // import the edited file by a link), which hold nothing to analyse again.
    // Who sees the edited file through them is among the dependents.
    const seeing = new Set([path]);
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
      if (namedOtherwise(model, path, group, program))
        return declined(OTHER_NAME);
      const found = dependentFiles(program, new Set([virtual]), true);
      if (!found) return declined(BEYOND_ITSELF);
      for (const other of found) {
        seeing.add(other);
        if (other !== path && known.has(other)) also.add(other);
      }
      if (tooMuch(also)) return declined(TOO_MUCH);
    }
    const names = new Set(loadedBy);
    // A receiver walk or an object-producer lookup in a file that cannot see
    // the edited one still reads it, or a file whose types follow it, where a
    // program-wide scan finds a write or a use there: extracted again too.
    for (const file of files)
      if (
        !seeing.has(file.path) &&
        (receiverWalkProjects(file.result).some(
          (project) =>
            names.has(project) &&
            (dependents.scanned || mayRead(file.result, project, seeing)),
        ) ||
          lookupProjects(file.result).some(
            (project) =>
              names.has(project) &&
              (dependents.scanned || mayLook(file.result, project, seeing)),
          ))
      )
        also.add(file.path);
  }
  if (tooMuch(also)) return declined(TOO_MUCH);
  let changedHere: string | undefined;
  const analysedIn = new Set<ProjectGroup>();
  /** The project analysed last, while its program is there. */
  let open: { group: ProjectGroup; session: Session } | undefined;
  const scope: Scope = {
    path,
    also,
    broken: false,
    analysed(group, session) {
      analysedIn.add(group);
      open = { group, session };
      if (here.delete(group)) changedHere = judge(compare(group));
      open = undefined;
      return !changedHere;
    },
  };
  // Failures the programs below find (a syntax error, a compiler
  // exception) other than a quiet failed file: then no scoped result.
  const failuresBefore = new Set(model.parseFailures.keys());
  const budgetCutsBefore = receiverStatistics.budgetCuts;
  // An edit no loading program can read otherwise (scoped-unseen.ts), in
  // programs that stay within their source budget: with the same imports they
  // load the same files, and nothing is left to compare.
  const unread =
    contained() &&
    [...loaded.values()].every((own) => own <= model.programCharacters);
  if (unread) count("analyze.typescript.containedEdits");
  const edit: ComparedEdit = {
    path,
    before: previous.text,
    followed: !!dependents,
    outside,
    instantiations: describable(everything, inOrder.length),
  };
  const compare = programComparison(model, edit, (group) =>
    open?.group === group ? open.session : undefined,
  );
  /** Why the edit is not scoped after one comparison, if it is not. */
  const judge = ({ changed, asked }: Comparison) =>
    changed ??
    (asked.some((failure) => !quiet(failure))
      ? "a loading program"
      : undefined);
  const toCompare = hooks.trustSurface || unread ? [] : inOrder;
  // Those of the projects analysed below start from their programs, here.
  const analysedRoots = new Set([path, ...also].map(toVirtual));
  const here = new Set(
    toCompare.filter(({ roots }) =>
      roots.some((root) => analysedRoots.has(root)),
    ),
  );
  const elsewhere = (toCompare.length ? runs : [])
    .map((run) => run.filter((group) => !here.has(group)))
    .filter((run) => run.length)
    .sort((a, b) => sizeOf(b[0]!) - sizeOf(a[0]!));
  for (const { length } of elsewhere)
    if (length > 1) count("analyze.typescript.comparedTogether", length);
  const workers = compareInWorkers({
    model,
    files,
    contexts: context.contextFiles,
    dependencies: context.dependencyInputs,
    edit,
    runs: elsewhere,
    cost: comparing(loadedIn(elsewhere)),
    workers: attempt.workers(model),
    reserved: context.reservedMemory ?? 0,
    signal: context.signal,
    started: attempt.started,
    judge,
  });
  try {
    await workers.handed;
    const result = analyseAgain();
    if (!result) return undefined;
    const changed =
      changeInRest() ??
      (await workers.finish(compareTogether(model, edit, compare)));
    if (changed) return declined(changed);
    return finished(result);
  } finally {
    workers.release();
  }

  /** Compares those left here, which nothing was analysed in. */
  function changeInRest(): string | undefined {
    for (const group of here) {
      const changed = judge(compare(group));
      if (changed) return changed;
    }
    return undefined;
  }
  /** The edited file and those that go along, analysed again. */
  function analyseAgain() {
    const analysed = run(model, scope);
    if (changedHere) return declined(changedHere);
    const item = analysed.find((entry) => entry.path === path);
    if (
      scope.broken ||
      owners.some((owner) => !analysedIn.has(owner)) ||
      !item ||
      !complete(item.result)
    )
      return declined("edited file's own analysis");
    if (analysed.length !== 1 + also.size)
      return declined("a walker's analysis");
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
    if (!dependents && writesOtherMembers(previous.result, item.result))
      return declined(OTHER_MEMBERS);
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
    return { item, walked };
  }

  /** The result, with every program compared. */
  function finished({
    item,
    walked,
  }: NonNullable<ReturnType<typeof analyseAgain>>): ScopedAnalysis | undefined {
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
        const recorded = (
          file.result.data as { linkPaths?: unknown } | undefined
        )?.linkPaths;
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
}
