// SPDX-License-Identifier: MIT
// One project's analysis: its session, the extraction of its files, and the
// links of a program with a failed file.
import type ts from "typescript";
import type {
  Diagnostic,
  GraphFile,
  Json,
  LibraryTarget,
  ParseResult,
} from "../../types.js";
import type { CompilerProcess } from "./compiler-process.js";
import type { libraryReader } from "./library.js";
import { nativeChecker } from "./native-checker.js";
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
import { groupExtractor } from "./analysis-extract.js";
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
  /** The native compiler, where it answers in place of 5.9's checker. */
  readonly native?: CompilerProcess | undefined;
}

// Keep a finished group's program out of the next group's frame (C-52).
export function analyzeGroup(run: GroupRun, group: ProjectGroup): void {
  const { native } = run;
  let opened: ReturnType<typeof nativeChecker> | undefined;
  const release = () => opened?.release();
  analyzeWith(
    run,
    group,
    native &&
      ((program, host) => {
        release();
        opened = nativeChecker(native, program, host, group);
        return opened.checker;
      }),
  );
  release();
}
function analyzeWith(
  run: GroupRun,
  group: ProjectGroup,
  otherChecker: Parameters<typeof openSession>[9],
): void {
  const { model, scope, hooks, quiet, captured, deliver, loadedBy, askedBy } =
    run;
  if (!group.roots.length) return;
  if (scope && !group.roots.some((root) => inScope(scope, root.slice(1))))
    return;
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
  const checkInOrder = otherChecker ? () => true : sourceOrderCheck();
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
    inherited,
    otherChecker,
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
    retract: run.retract,
    namesOnly: otherChecker !== undefined,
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
      const diagnostics: Diagnostic[] = group.limitations.map((message) => ({
        message,
      }));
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
        .map((source) => fromVirtual(source.fileName))
        .filter(
          (path): path is string => path !== undefined && captured.has(path),
        ),
    ),
  );
  askedBy.set(group, unseen);
  if (scope) {
    // Anything that makes this project's answers depend on the files
    // extracted with it: no scoped result.
    scope.sessions.set(group, session);
    if (
      session.drops ||
      session.rebuilds ||
      session.renewals ||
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
}
