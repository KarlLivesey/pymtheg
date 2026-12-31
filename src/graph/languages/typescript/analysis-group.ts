// SPDX-License-Identifier: MIT
// One project's analysis: its session, the extraction of its files, and the
// links of a program with a failed file.
import { absentBaseText } from "./absent-base.js";
import type ts from "typescript";
import type {
  Diagnostic,
  GraphFile,
  Json,
  LibraryTarget,
  ParseResult,
} from "../../types.js";
import type { libraryReader } from "./library.js";
import {
  fromVirtual,
  type ProjectGroup,
  type ProjectModel,
} from "./project.js";
import {
  COMPILER_FAILURE,
  compilerFailure,
  groupName,
  MODULE_VERSION,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import { flowLimit } from "./flow-limit.js";
import { sourceOrderCheck } from "./analysis-source-order.js";
import type { SharedAnswers } from "./project-host.js";
import { projectView } from "./project-view.js";
import { dropTouching } from "./added-types.js";
import { sharedProjects } from "./shared-projects.js";
import { groupExtractor } from "./analysis-extract.js";
import type { ReachingNames } from "./assumption-reach.js";
import {
  assume,
  invalidResult,
  operationalFailure,
} from "./analysis-results.js";
import {
  inScope,
  openSession,
  type Scope,
  type Session,
} from "./analysis-session.js";

/** What one project's analysis reads and writes of the whole analysis. */
export interface GroupRun {
  readonly model: ProjectModel;
  readonly scope: Scope | undefined;
  readonly hooks: TypeScriptModuleOptions;
  /** A failed file a loading program may read (see `analyze`). */
  readonly quiet: (path: string) => boolean;
  readonly captured: ReadonlySet<string>;
  readonly byPath: ReadonlyMap<string, GraphFile>;
  readonly libraries: ReturnType<typeof libraryReader>;
  /**
   * Delivers one file's result (held back for a tied file). `order` places
   * it among the analysis's events when groups run in parallel.
   */
  readonly deliver: (path: string, result: ParseResult, order?: number) => void;
  /** Fails a file the compiler threw on after others read it. */
  readonly retract: (path: string, message: string, order?: number) => void;
  /** Projects analysed so far: the captured files their programs loaded. */
  readonly loadedBy: Map<ProjectGroup, Set<string>>;
  /** The failed files each project's program asked for (C-38). */
  readonly askedBy: Map<ProjectGroup, ReadonlySet<string>>;
  /** The names by which each project's assumptions reach files, if any. */
  readonly namedBy: Map<ProjectGroup, ReachingNames>;
}

// Keep a finished group's program out of the next group's frame (C-52).
export function analyzeGroup(run: GroupRun, group: ProjectGroup): void {
  const { scope } = run;
  if (!group.roots.length) return;
  if (scope && !group.roots.some((root) => inScope(scope, root.slice(1))))
    return;
  extractGroup(run, group, openGroup(run, group));
}

/** A group's program, with what its host was asked for. */
interface OpenGroup {
  readonly session: Session;
  /** The failed files the program asked for. */
  readonly requested: ReadonlySet<string> | undefined;
  readonly checkInOrder: ReturnType<typeof sourceOrderCheck>;
  /** The compiler's flow-limit reports before the program was built. */
  readonly reportsBefore: number;
}

function openGroup(run: GroupRun, group: ProjectGroup): OpenGroup {
  const { model, hooks, captured } = run;
  const roots = () =>
    group.roots.filter((root) => !model.parseFailures.has(root.slice(1)));
  const ownRoots = new Set(group.roots.map((root) => root.slice(1)));
  let latestRequested: ReadonlySet<string> | undefined;
  /** Compiler failures of other projects that this program loads. */
  const inherited = () => {
    if (!latestRequested) return 0;
    let count = 0;
    for (const path of latestRequested)
      if (
        !ownRoots.has(path) &&
        model.parseFailures.get(path)?.startsWith(COMPILER_FAILURE)
      )
        count++;
    return count;
  };
  const reportsBefore = flowLimit.reports;
  const checkInOrder = sourceOrderCheck();
  const session: Session = openSession(
    roots,
    group.options,
    () => {
      const host = model.host(group);
      latestRequested = model.requested(host);
      return host;
    },
    model.parseFailures,
    captured,
    group.references,
    // Any syntactic diagnostic fails a file: also the compiler's
    // syntax-phase checks the parser does not make (TypeScript-only
    // syntax in a JS file, TS8xxx).
    (program, fail) => {
      let failedAny = dropTouching(group, program);
      // program-reader: own-file (scoped-readers.ts PROGRAM_READERS)
      for (const source of program.getSourceFiles()) {
        const path = fromVirtual(source.fileName);
        if (path === undefined || !captured.has(path)) continue;
        let extra: readonly ts.Diagnostic[];
        try {
          hooks.syntaxFault?.(path);
          extra = program.getSyntacticDiagnostics(source);
        } catch (error) {
          // The compiler threw on this file: it fails, absent from the
          // next build, under the session's cap.
          fail(path, compilerFailure(error));
          failedAny = true;
          continue;
        }
        if (extra.length && model.failSyntax(path, extra)) failedAny = true;
      }
      return failedAny;
    },
    hooks,
    inherited,
  );
  return { session, requested: latestRequested, checkInOrder, reportsBefore };
}

/** Extracts and delivers a group's own files from an open program. */
function extractGroup(
  run: GroupRun,
  group: ProjectGroup,
  { session, requested, checkInOrder, reportsBefore }: OpenGroup,
): void {
  const { model, scope, quiet, captured, deliver, loadedBy, askedBy } = run;
  if (model.dependencyLimit(group)) {
    for (const root of group.roots)
      deliver(
        root.slice(1),
        operationalFailure(
          "Installed declarations exceed the TypeScript program's input budget",
        ),
      );
    return;
  }
  const { extractWith, unseen, reachingNames } = groupExtractor({
    checkInOrder,
    model,
    group,
    captured,
    byPath: run.byPath,
    libraries: run.libraries,
    latestRequested: requested,
    retract: run.retract,
  });
  // A file dropped while this project is extracted (the compiler threw
  // on it) changes the program: the project is extracted again from its
  // first file, so files before and after the drop agree. Each round
  // needs a further drop, and drops are capped (MAX_COMPILER_FAILURES).
  let analysed: [string, ParseResult][];
  for (;;) {
    analysed = [];
    const dropsBefore = session.drops;
    for (const root of group.roots) {
      const path = root.slice(1);
      if (scope && !inScope(scope, path)) continue;
      // A file that cannot be read is not valid code: it has failed, with
      // its syntax errors (first by position) as diagnostics.
      const syntax = model.syntaxFailures.get(path);
      if (syntax) {
        analysed.push([path, invalidResult(syntax, undefined)]);
        continue;
      }
      const data: { [key: string]: Json } = {
        analyzer: MODULE_VERSION,
        project: group.config,
      };
      if (group.config === null) data.inferredProgram = groupName(group);
      if (group.notes.length) data.configNotes = [...group.notes];
      // Locally bound module-system names the compiler saw renamed (rename.ts).
      const renamed = model.renames.get(path);
      if (renamed) {
        if (renamed.renamed.length)
          data.renamedForCompiler = [...renamed.renamed];
        if (renamed.uncertain.length)
          data.dynamicScopeOccurrences = renamed.uncertain.length;
      }
      const diagnostics: Diagnostic[] = [
        ...group.limitations,
        ...group.absentBases.map(absentBaseText),
      ].map((message) => ({ message }));
      if (renamed?.uncertain.length)
        diagnostics.push({
          message: `${renamed.uncertain.length} occurrence(s) of require/module/exports cannot be decided statically (with, direct eval, reassignment, or a createRequire base other than this file); their links are unresolved`,
        });
      analysed.push([
        path,
        extractWith(session, path, data, diagnostics, renamed),
      ]);
    }
    if (session.drops === dropsBefore) break;
  }

  // program-reader: loaded-by (scoped-readers.ts PROGRAM_READERS)
  loadedBy.set(
    group,
    new Set(
      session.program
        .getSourceFiles()
        .map((source) => fromVirtual(model.realName(group, source.fileName)))
        .filter(
          (path): path is string => path !== undefined && captured.has(path),
        ),
    ),
  );
  askedBy.set(group, unseen);
  const names = reachingNames(session);
  if (names) run.namedBy.set(group, names);
  if (scope) {
    // Anything that makes this project's answers depend on the files
    // extracted with it: no scoped result.
    if (
      session.drops ||
      session.rebuilds ||
      session.renewals ||
      session.releases ||
      [...unseen].some((asked) => !quiet(asked))
    ) {
      scope.broken = true;
      return;
    }
  }
  // TS2563 can turn off narrowing for subsequent files on this checker.
  // A scoped edit might skip the file that triggered it. Keep this fact
  // on every successful result.
  const flowLimited = flowLimit.reports !== reportsBefore;
  for (const [path, result] of analysed) {
    let final = result;
    if (flowLimited && result.status !== "failed")
      final = {
        ...result,
        data: { ...(result.data as Record<string, Json>), flowLimited: true },
      };
    // One rule, one place: a program with a failed file among those it
    // would include flags every link it computed (failed links excepted).
    if (unseen.size && final.status !== "failed")
      final = {
        ...final,
        links: final.links.map((link) => {
          const data = {
            ...((link.data ?? {}) as { [key: string]: Json }),
          };
          const outside = data.libraryFacts as unknown as
            | LibraryTarget[]
            | undefined;
          if (
            data.reason === "invalid-code" ||
            (outside?.length &&
              outside.every(
                (fact) =>
                  fact.evidence === "import-path" ||
                  fact.evidence === "import-binding",
              ))
          )
            return link;
          assume(data, "no-unseen-declarations");
          return { ...link, data };
        }),
      };
    deliver(path, final);
  }
  if (scope && !scope.analysed(group, session)) scope.broken = true;
}

/**
 * Analyses projects of the same settings, those that can be one program as
 * one (shared-projects.ts), and reports each project once its results are
 * delivered. A shared program that is not built and read in one go (a file
 * the compiler throws on, a limit, a budget) is given up: its projects are
 * then analysed each in its own, as if nothing had been shared.
 */
export function analyzeProjects(
  run: GroupRun,
  groups: readonly ProjectGroup[],
  delivered: (group: ProjectGroup) => void = () => {},
): void {
  const done = (group: ProjectGroup) => {
    delivered(group);
    run.model.finished(group);
  };
  const separately = (each: readonly ProjectGroup[]) => {
    for (const group of each) {
      analyzeGroup(run, group);
      done(group);
    }
  };
  if (groups.length < 2 || run.scope || Object.keys(run.hooks).length)
    return separately(groups);
  for (const { members, answers } of sharedProjects(run.model, groups)) {
    if (members.length > 1 && analyzeShared(run, members, answers, done))
      continue;
    if (members.length === 1) run.model.startFrom(members[0]!, answers);
    separately(members);
  }
}

/** Analyses projects in one program; false, with nothing delivered, when
 * they are to be analysed each in its own. */
function analyzeShared(
  run: GroupRun,
  members: readonly ProjectGroup[],
  answers: SharedAnswers,
  done: (group: ProjectGroup) => void,
): boolean {
  const { model } = run;
  const failuresBefore = new Set(model.parseFailures.keys());
  const shared = model.sharedGroup(members, answers);
  const open = openGroup(run, shared);
  const { session } = open;
  const asIntended = () =>
    session.builds === 1 + session.releases &&
    flowLimit.reports === open.reportsBefore &&
    !open.requested?.size &&
    !model.dependencyLimit(shared);
  const results: { group: ProjectGroup; deliver: () => void }[] = [];
  let retracted = false;
  for (const group of members) {
    if (!asIntended() || retracted) break;
    const events: Parameters<GroupRun["deliver"]>[] = [];
    extractGroup(
      {
        ...run,
        deliver: (...event) => void events.push(event),
        retract: () => void (retracted = true),
      },
      group,
      { ...open, session: viewedSession(session, group) },
    );
    results.push({
      group,
      deliver: () => {
        for (const event of events) run.deliver(...event);
      },
    });
  }
  if (!asIntended() || retracted) {
    // What failed only in this program has not failed in the projects' own.
    for (const path of [...model.parseFailures.keys()])
      if (!failuresBefore.has(path) && !model.syntaxFailures.has(path))
        model.parseFailures.delete(path);
    for (const group of members) {
      run.loadedBy.delete(group);
      run.askedBy.delete(group);
      run.namedBy.delete(group);
    }
    return false;
  }
  for (const { group, deliver } of results) {
    deliver();
    done(group);
  }
  return true;
}

/** A shared session as one project sees it (project-view.ts). */
function viewedSession(session: Session, group: ProjectGroup): Session {
  const program = {
    get: () => projectView(session.program, group),
    enumerable: true,
  };
  return Object.create(session, { program }) as Session;
}
