// SPDX-License-Identifier: MIT
// One project's analysis: its session, the extraction of its files, the
// neutral programs of the differential analysis, and the links of a program
// with a failed file.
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
import type { Renamed } from "./rename.js";
import { libraryFilesKey } from "./project-parses.js";
import { taintFinished } from "./taint.js";
import { neutralizeAssumed } from "./untrusted.js";
import {
  COMPILER_FAILURE,
  compilerFailure,
  exhaustedSessions,
  groupName,
  MODULE_VERSION,
  statistics,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import { flowLimit } from "./checker-bound.js";
import { sourceOrderCheck } from "./analysis-source-order.js";
import { groupExtractor } from "./analysis-extract.js";
import {
  assume,
  differing,
  invalidResult,
  labelled,
  operationalFailure,
} from "./analysis-results.js";
import {
  inScope,
  openSession,
  type Scope,
  type Session,
} from "./analysis-session.js";
import {
  assumedDependents,
  declaringFiles,
  withPlainReads,
  withWorkspaceAssumptions,
} from "./analysis-workspace.js";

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
}

// Keep a finished group's program out of the next group's frame (C-52).
export function analyzeGroup(run: GroupRun, group: ProjectGroup): void {
  const { model, scope, hooks, quiet, captured, deliver, loadedBy, askedBy } =
    run;
  if (!group.roots.length) return;
  if (scope && !group.roots.some((root) => inScope(scope, root.slice(1))))
    return;
  const roots = () =>
    group.roots.filter((root) => !model.parseFailures.has(root.slice(1)));
  const ownRoots = new Set(group.roots.map((root) => root.slice(1)));
  // Consecutive programs with the same library options share the library
  // files (the inferred projects all have one set).
  const libraryKey = libraryFilesKey(group);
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
  let normal: Session | undefined = openSession(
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
    model.hasWorkspacePackages,
    // Any syntactic diagnostic fails a file: also the compiler's
    // syntax-phase checks the parser does not make (TypeScript-only
    // syntax in a JS file, TS8xxx).
    (program, fail) => {
      let failedAny = false;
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
    checkInOrder,
    inherited,
    libraryKey,
  );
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
  const { extractWith, unseen } = groupExtractor({
    checkInOrder,
    model,
    group,
    captured,
    byPath: run.byPath,
    libraries: run.libraries,
    latestRequested,
    isNormal: (session) => session === normal,
    retract: run.retract,
  });
  // A file dropped while this project is extracted (the compiler threw
  // on it) changes the program: the project is extracted again from its
  // first file, so files before and after the drop agree. Each round
  // needs a further drop, and drops are capped (MAX_COMPILER_FAILURES).
  let analysed: [string, ParseResult][];
  for (;;) {
    analysed = [];
    const dropsBefore = normal.drops;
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
      const diagnostics: Diagnostic[] = group.limitations.map((message) => ({
        message,
      }));
      if (renamed?.uncertain.length)
        diagnostics.push({
          message: `${renamed.uncertain.length} occurrence(s) of require/module/exports cannot be decided statically (with, direct eval, reassignment, or a createRequire base other than this file); their links are unresolved`,
        });
      analysed.push([
        path,
        extractWith(normal, path, data, diagnostics, renamed),
      ]);
    }
    if (normal.drops === dropsBefore) break;
  }

  // ----- differential analysis for the bundler assumption -----
  // A free require/module in an ES module read as the loader: one
  // neutral program with it renamed to an undeclared name; a link whose
  // outcome differs there rests on the assumption.
  const assumedTexts = new Map<string, string>();
  // program-reader: renames (scoped-readers.ts PROGRAM_READERS)
  for (const source of normal.program.getSourceFiles()) {
    const path = fromVirtual(source.fileName);
    if (path === undefined || !captured.has(path)) continue;
    const offsets = model.renames.get(path)?.assumed ?? [];
    if (offsets.length)
      assumedTexts.set(
        path,
        neutralizeAssumed(source.text, offsets, model.fresh.uncertain),
      );
  }
  // program-reader: loaded-by (scoped-readers.ts PROGRAM_READERS)
  loadedBy.set(
    group,
    new Set(
      normal.program
        .getSourceFiles()
        .map((source) => fromVirtual(source.fileName))
        .filter(
          (path): path is string => path !== undefined && captured.has(path),
        ),
    ),
  );
  askedBy.set(group, unseen);
  // Share the parse cache directly. Read the host in a short-lived
  // frame, since TypeScript's realpath wrapper holds its program.
  const { sharedSources, projectedEntries } = (() => {
    const host = normal.host;
    return {
      sharedSources: model.parsedFiles(host),
      projectedEntries: model.unbuiltEntries(host),
    };
  })();
  const workspaceAssumed =
    projectedEntries &&
    [...projectedEntries.values()].some((entry) => entry.assumed);
  if (scope) {
    // Anything that makes this project's answers depend on the files
    // extracted with it: no scoped result. (The differential programs
    // below run for the scoped files as for any; the edited file's
    // surface is compared in them, analysis-scoped.ts.)
    scope.sessions.set(group, normal);
    if (
      normal.drops ||
      normal.rebuilds ||
      normal.renewals ||
      [...unseen].some((asked) => !quiet(asked)) ||
      // The failed-file walk charges every node of the program (C-52):
      // after an edit of the syntax, whether it stays within its budget
      // is known only from this program's own walk, which must have run.
      (unseen.size > 0 &&
        !scope.sameSyntax() &&
        !taintFinished(normal.checker)) ||
      exhaustedSessions.has(normal)
    ) {
      scope.broken = true;
      return;
    }
  }
  // Only files that can see an assumed entry differ without it: those
  // that import its source, directly or through other checkout files
  // (C-46 review: the neutral pass extracted every file).
  let dependents = workspaceAssumed
    ? assumedDependents(normal.program, projectedEntries)
    : undefined;
  // What the routed program declares beyond its own files, by file:
  // compared below with the program without the route (C-46 review 6).
  const routedDeclaring = workspaceAssumed
    ? declaringFiles(normal.program)
    : undefined;
  normal = undefined;
  const differential = (
    texts: ReadonlyMap<string, string>,
    plainWorkspaceEntries: boolean,
  ) => {
    statistics.neutralPrograms++;
    const failures = new Map(model.parseFailures);
    const neutral = openSession(
      () => group.roots.filter((root) => !failures.has(root.slice(1))),
      group.options,
      () =>
        model.host(group, {
          texts,
          sharedSources,
          failures,
          plainWorkspaceEntries,
        }),
      failures,
      captured,
      group.references,
      model.hasWorkspacePackages,
      undefined,
      hooks,
      checkInOrder,
      undefined,
      libraryKey,
    );
    const extract = (path: string) => {
      const renamed = model.renames.get(path);
      // The assumed loader becomes an undeclared name (see rename.ts).
      const context: Renamed | undefined =
        texts.has(path) && renamed?.assumed.length
          ? {
              ...renamed,
              uncertain: [...renamed.uncertain, ...renamed.assumed],
              assumed: [],
            }
          : renamed;
      const other = extractWith(neutral, path, {}, [], context);
      statistics.neutralExtracted++;
      return other;
    };
    return Object.assign(extract, {
      // program-reader: assumed-workspace-entry (scoped-readers.ts PROGRAM_READERS)
      files: new Set(
        neutral.program.getSourceFiles().map((source) => source.fileName),
      ),
    });
  };
  // Each differential extraction's receiver walks read files as the
  // normal one's do: their reads are the file's too (withPlainReads), so a
  // scoped re-index finds every walker of an edited file.
  if (assumedTexts.size) {
    const withoutBundler = differential(assumedTexts, false);
    analysed = analysed.map(([path, result]) => {
      if (result.status === "failed") return [path, result];
      const neutral = withoutBundler(path);
      return [
        path,
        withPlainReads(labelled(result, differing(result, neutral)), neutral),
      ];
    });
  }
  if (workspaceAssumed && dependents?.size !== 0) {
    const withoutWorkspace = differential(new Map(), true);
    // A file in the program only because of an assumed route, however
    // it got there (an import, a `/// <reference>` of any kind, a type
    // package), that declares globals or augments a module reaches
    // files that never import the route: every file is checked.
    if ([...routedDeclaring!].some((file) => !withoutWorkspace.files.has(file)))
      dependents = undefined;
    let plain: [string, ParseResult][] = analysed.map(([path, result]) => [
      path,
      result.status === "failed" ||
      (dependents !== undefined && !dependents.has(path))
        ? result
        : withoutWorkspace(path),
    ]);
    if (assumedTexts.size) {
      const withoutEither = differential(assumedTexts, true);
      plain = plain.map(([path, result]) => {
        if (
          result.status === "failed" ||
          (dependents !== undefined && !dependents.has(path))
        )
          return [path, result];
        const neutral = withoutEither(path);
        return [
          path,
          withPlainReads(labelled(result, differing(result, neutral)), neutral),
        ];
      });
    }
    analysed = analysed.map(([path, result], index) => [
      path,
      withPlainReads(
        withWorkspaceAssumptions(result, plain[index]![1]),
        plain[index]![1],
      ),
    ]);
  }
  // TS2563 can turn off narrowing for subsequent files on this checker.
  // A scoped edit might skip the file that triggered it. Keep this fact
  // on every successful result, including when a neutral program hit it.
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
}
