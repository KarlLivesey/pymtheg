// SPDX-License-Identifier: MIT
// Programs and checkers for one config's roots (sessions), rebuilt after
// compiler overflows and exceptions, and the checker wrapper that attributes
// a compiler exception to the file last asked about.
import ts from "typescript";
import {
  boundedPhase,
  checkerCall,
  inBoundedPhase,
  setCallBound,
} from "./checker-bound.js";
import { nonReturningFlow } from "./flow.js";
import {
  setGraphBudgets,
  setJudgeBudget,
  setJudgeProgramBudget,
} from "./judge.js";
import {
  fromVirtual,
  libraryFilesFor,
  toVirtual,
  type ProjectGroup,
} from "./project.js";
import { setTaintBudget } from "./taint.js";
import {
  COMPILER_FAILURE,
  compilerFailure,
  statistics,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";

const isStackLimit = (error: unknown) =>
  error instanceof RangeError && /call stack/i.test(error.message);
/** Files a session fails for compiler exceptions before failing the rest. */
const MAX_COMPILER_FAILURES = 100;
/**
 * Source files whose flow analysis returns (flow.ts). The answer reads only
 * the file's bound flow graph, which a file gets once, and projects share
 * parsed files, so each is checked once, not once per program.
 */
const returningFlow = new WeakSet<ts.SourceFile>();
/**
 * Checker questions the extraction asks again and again about one node,
 * answered once per checker. The compiler does not keep these answers: a
 * property access re-checks its receiver, walking the flow graph back
 * through its function each time. On a minified bundle's huge functions
 * that was most of the analysis (swc's 11 MB typescript.js: 392,158
 * symbol and 140,711 type questions, 42% and 51% of them repeats, 1,305 s
 * of 1,552 s). Outside a bounded phase the checker's state no longer
 * changes the answer for a node, so it is the same answer.
 */
const REMEMBERED = new Set(["getSymbolAtLocation", "getTypeAtLocation"]);
/** The node the module last passed to a checker method (see `attributed`). */
let lastAsked: ts.Node | undefined;
/**
 * The checker, with every method recording the node it is asked about. A
 * compiler exception is then attributed to the file of the last node asked
 * about: a whole-program walk (taint.ts reads every file's declarations at a
 * file's first lookup) throws while reading another file's declaration, and
 * that file, not the one being extracted, is what the compiler cannot read.
 */
function attributed(
  checker: ts.TypeChecker,
  fault?: TypeScriptModuleOptions["checkerFault"],
): ts.TypeChecker {
  /** This checker's answers for one node, by method (see REMEMBERED). */
  const answers = new Map<string, WeakMap<ts.Node, unknown>>();
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(checker))
    wrapped[key] =
      typeof value === "function"
        ? (...args: unknown[]) => {
            const first = args[0] as { kind?: unknown } | undefined;
            const node =
              first && typeof first.kind === "number"
                ? (first as ts.Node)
                : undefined;
            if (node) lastAsked = node;
            fault?.(key, node);
            const call = () =>
              checkerCall(checker, () =>
                (value as (...inner: unknown[]) => unknown).apply(
                  checker,
                  args,
                ),
              );
            if (
              !node ||
              args.length !== 1 ||
              !REMEMBERED.has(key) ||
              inBoundedPhase()
            )
              return call();
            let known = answers.get(key);
            if (!known) answers.set(key, (known = new WeakMap()));
            if (known.has(node)) return known.get(node);
            const answer = call();
            known.set(node, answer);
            return answer;
          }
        : value;
  return wrapped as unknown as ts.TypeChecker;
}
/** The captured file of the node last asked about, if any. */
export const askedFile = (): string | undefined => {
  const file = lastAsked?.getSourceFile()?.fileName;
  return file === undefined ? undefined : fromVirtual(file);
};
/** Forgets the node last asked about, which holds its file. */
export const forgetAsked = () => {
  lastAsked = undefined;
};

/**
 * A scoped analysis (C-38): only `path` is extracted, in its own project.
 * `broken` records anything that would make the result differ from a full
 * analysis's; the caller then runs the full analysis.
 */
export interface Scope {
  path: string;
  /** The session of each project that owns the file (several when tied). */
  sessions: Map<ProjectGroup, Session>;
  sameSyntax: () => boolean;
  broken: boolean;
}

/** A program and checker over one config's roots, rebuilt after overflows. */
export interface Session {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly host: ts.CompilerHost;
  /** Parser and binder failures of this session's files. */
  readonly failures: Map<string, string>;
  rebuilds: number;
  /** Build a fresh checker. True when this also enables full dependency warm-up. */
  rebuild(): boolean;
  /**
   * The compiler threw on this file: it fails with `message`, and the
   * program is rebuilt without it, resuming the warm-up.
   */
  drop(path: string, message: string): void;
  /** Files this session has failed for compiler exceptions so far. */
  readonly drops: number;
}

/**
 * Opens a session. The host caches parsed files, so rebuilding a program
 * after a checker overflow (see CheckerLimit) re-binds but never re-parses.
 * The binder writes into cached SourceFiles: after a binder overflow that
 * cache is corrupt, so the host (and its cache) is replaced. The binder runs
 * inside getTypeChecker(): a binder overflow is traced to the file(s) that
 * cause it, which then fail alone (like parser failures). Workspace programs
 * warm their owned files first and let the checker infer imported types on
 * demand. After a stack limit, retry with the full source-order warm-up
 * before skipping any lookup.
 */
export function openSession(
  roots: () => string[],
  options: ts.CompilerOptions,
  makeHost: () => ts.CompilerHost,
  failures: Map<string, string>,
  captured: ReadonlySet<string>,
  projectReferences: readonly ts.ProjectReference[] | undefined,
  lazyDependencies: boolean,
  /**
   * Fails files with syntactic diagnostics the parser alone does not
   * report; true to rebuild. A file the compiler throws on goes to `fail`
   * (the session's one cap on contained exceptions).
   */
  validate:
    | ((
        program: ts.Program,
        fail: (path: string, message: string) => void,
      ) => boolean)
    | undefined,
  hooks: TypeScriptModuleOptions,
  /**
   * Files this program loads from other projects that the compiler failed
   * on there: they count toward this program's cap too.
   */
  inherited: () => number = () => 0,
  /** Programs of one key may share parsed library files (`libraryFilesFor`). */
  libraryKey?: string,
): Session {
  let host = makeHost();
  /**
   * The host's own realpath. Building a program replaces `host.realpath`
   * with a wrapper over that program and never restores it, so every
   * program built on a reused host would wrap the previous program's
   * wrapper and keep that program alive. Each build starts from this.
   */
  let ownRealpath = host.realpath?.bind(host);
  const replaceHost = () => {
    host = makeHost();
    ownRealpath = host.realpath?.bind(host);
  };
  let fullWarmup = !lazyDependencies;
  /** Captured files whose warm-up overflowed: never warmed again. */
  const warmSkip = new Set<string>();
  /**
   * Files an earlier checker of this session warmed. A program rebuilt
   * because the compiler threw on a file resumes the warm-up with the files
   * not yet warmed: repeating it from the start would cost a whole warm-up
   * per failing file. Any other rebuild warms from the start (cleared).
   */
  const warmed = new Set<string>();
  let lastProgram: ts.Program | undefined;
  /** Programs this session has built. */
  let built = 0;
  const compile = () => {
    statistics.programs++;
    // Every program after the first gets a fresh host and parse cache. The
    // checker merges script-global declarations (a corpus of thousands of
    // scripts declaring `marker`) into symbols that live on in the cached
    // source files, so on a program built over the same cache each merge
    // appended them again: on microsoft/TypeScript, 14 rebuilds took one
    // symbol to 34.5 million declarations and the index out of the default
    // heap (C-52, docs/changes/C-52.md).
    if (built++ > 0) replaceHost();
    // C-69: the cached library files carry the last checker's facts on
    // their symbols, so reusing them kept every earlier program alive while
    // this one was built. On Effect's installed checkout the 3.9 GiB tests
    // program outlived its project and the next program exhausted the
    // default heap. Each program parses its own library files instead,
    // except consecutive programs of one key (the inferred projects).
    libraryFilesFor(libraryKey);
    lastAsked = undefined;
    if (ownRealpath) host.realpath = ownRealpath;
    const program = ts.createProgram({
      rootNames: roots(),
      options,
      host,
      ...(projectReferences?.length ? { projectReferences } : {}),
    });
    try {
      const checker = attributed(program.getTypeChecker(), hooks.checkerFault);
      if (hooks.checkerInstantiations !== undefined)
        setCallBound(checker, hooks.checkerInstantiations);
      if (hooks.taintSteps !== undefined)
        setTaintBudget(checker, hooks.taintSteps);
      if (hooks.judgeSteps !== undefined)
        setJudgeBudget(checker, hooks.judgeSteps);
      if (hooks.judgeProgramSteps !== undefined)
        setJudgeProgramBudget(checker, hooks.judgeProgramSteps);
      const { graphSteps, graphProgramSteps } = hooks;
      if (graphSteps !== undefined || graphProgramSteps !== undefined)
        setGraphBudgets(checker, {
          ...(graphSteps !== undefined ? { steps: graphSteps } : {}),
          ...(graphProgramSteps !== undefined
            ? { programSteps: graphProgramSteps }
            : {}),
        });
      return { program, checker };
    } catch (error) {
      lastProgram = program;
      throw error;
    }
  };
  /**
   * A build's exception, as its kind and message only: the exception holds
   * the compiler's stack frames and through them its checker, which must
   * not outlive the build.
   */
  type Thrown = { limit: boolean; message: string };
  const thrown = (error: unknown): Thrown => ({
    limit: isStackLimit(error),
    message: compilerFailure(error),
  });
  /** Builds a program and its checker, or says what was thrown. */
  const attempt = ():
    | { program: ts.Program; checker: ts.TypeChecker }
    | Thrown => {
    try {
      return compile();
    } catch (error) {
      return thrown(error);
    }
  };
  /** The file whose warm-up threw, with what was thrown. */
  const warmProgram = (
    program: ts.Program,
    checker: ts.TypeChecker,
  ): ({ path: string; blame: string | undefined } & Thrown) | undefined => {
    // program-reader: warm-up (scoped-readers.ts PROGRAM_READERS)
    const owned = fullWarmup ? undefined : new Set(program.getRootFileNames());
    for (const source of program.getSourceFiles()) {
      const path = fromVirtual(source.fileName);
      if (
        path === undefined ||
        !captured.has(path) ||
        warmSkip.has(path) ||
        warmed.has(path) ||
        (owned && !owned.has(source.fileName))
      )
        continue;
      const warm = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) || ts.isBindingElement(node))
          checker.getTypeAtLocation(node.name);
        else if (
          (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
          node.body
        ) {
          const signature = checker.getSignatureFromDeclaration(node);
          if (signature) checker.getReturnTypeOfSignature(signature);
        }
        ts.forEachChild(node, warm);
      };
      lastAsked = undefined;
      try {
        // A query past its instantiation bound stops as a stack limit does:
        // this file's warm-up is skipped (checker-bound.ts).
        boundedPhase(checker, () => warm(source));
      } catch (error) {
        return { path, blame: askedFile(), ...thrown(error) };
      }
      warmed.add(path);
    }
    return undefined;
  };
  /** Files this session failed for compiler exceptions. */
  let compilerFailures = 0;
  /**
   * Fails a file the compiler threw on: it is absent from every later
   * program. Past MAX_COMPILER_FAILURES, every remaining root fails too.
   */
  const failCompiler = (path: string, message: string) => {
    // Already failed (by the cap, say): neither counted nor relabelled.
    if (failures.has(path)) return;
    failures.set(path, message);
    if (++compilerFailures + inherited() < MAX_COMPILER_FAILURES) return;
    for (const root of roots()) {
      const other = root.slice(1);
      if (!failures.has(other))
        failures.set(
          other,
          `${COMPILER_FAILURE}: the compiler threw on ${MAX_COMPILER_FAILURES} files of this project, so the rest were not analysed`,
        );
    }
  };
  /** Flow-graph answers per flow node, kept across this session's builds. */
  const flowMemo = new WeakMap<object, boolean>();
  /** Source files already checked for non-returning flow. */
  const flowChecked = new WeakSet<ts.SourceFile>();
  /** Fails the captured files whose flow analysis would not return; true if any. */
  // program-reader: own-file (scoped-readers.ts PROGRAM_READERS)
  const failNonReturning = (program: ts.Program): boolean => {
    let failedAny = false;
    for (const source of program.getSourceFiles()) {
      if (returningFlow.has(source)) continue;
      const path = fromVirtual(source.fileName);
      if (path === undefined || !captured.has(path) || flowChecked.has(source))
        continue;
      flowChecked.add(source);
      const at = nonReturningFlow(source, flowMemo);
      if (!at) {
        returningFlow.add(source);
        continue;
      }
      const { line, character } = source.getLineAndCharacterOfPosition(
        at.getStart(source),
      );
      failCompiler(
        path,
        `${COMPILER_FAILURE}: its control-flow analysis would not return (the compiler follows a cycle of flow nodes from line ${line + 1}, column ${character + 1} without a limit)`,
      );
      failedAny = true;
    }
    return failedAny;
  };
  /**
   * The root whose addition makes building the program throw (not a stack
   * limit), by bisecting the root list: the shortest prefix that throws ends
   * with it. Deterministic; a fresh host per attempt.
   */
  const firstThrowing = (): string[] => {
    const list = roots();
    const throws = (count: number) => {
      try {
        ts.createProgram({
          rootNames: list.slice(0, count),
          options,
          host: makeHost(),
          ...(projectReferences?.length ? { projectReferences } : {}),
        }).getTypeChecker();
        return false;
      } catch (inner) {
        return !isStackLimit(inner);
      }
    };
    let low = 0;
    let high = list.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (throws(middle)) high = middle;
      else low = middle;
    }
    return high > 0 ? [list[high - 1]!.slice(1)] : [];
  };
  /**
   * One attempt at a usable program: the program, or undefined to try again
   * (a file failed and is left out). Each attempt runs in its own call, so
   * nothing of a discarded program stays in the frame that builds the next
   * one (C-52: a heap snapshot near the limit held the previous program
   * from the stack while the next was parsed).
   */
  const buildOnce = ():
    | { program: ts.Program; checker: ts.TypeChecker }
    | undefined => {
    const compiled = attempt();
    if ("message" in compiled) {
      const limit = compiled.limit;
      // The binder completes a file by setting classifiableNames; the
      // file it was inside when the stack ran out (or the compiler
      // threw) has locals but not that. Otherwise, reproduce file by file.
      // program-reader: compiler-limits (scoped-readers.ts PROGRAM_READERS)
      const unfinished = (lastProgram?.getSourceFiles() ?? [])
        .filter((source) => {
          const state = source as ts.SourceFile & {
            locals?: unknown;
            classifiableNames?: unknown;
          };
          return !!state.locals && !state.classifiableNames;
        })
        .map((source) => fromVirtual(source.fileName))
        .filter(
          (path): path is string => path !== undefined && captured.has(path),
        );
      lastProgram = undefined;
      const culprits = unfinished.length
        ? unfinished
        : limit
          ? roots()
              .map((root) => root.slice(1))
              .filter((path) => {
                try {
                  // A fresh host per candidate: a fresh parse, a fresh bind.
                  ts.createProgram({
                    rootNames: [toVirtual(path)],
                    options: { ...options, noResolve: true, noLib: true },
                    host: makeHost(),
                  }).getTypeChecker();
                  return false;
                } catch (inner) {
                  if (!isStackLimit(inner)) throw inner;
                  return true;
                }
              })
          : firstThrowing();
      // Not reproducible file by file: fail this config's files only.
      if (!culprits.length)
        culprits.push(...roots().map((root) => root.slice(1)));
      for (const path of culprits)
        if (limit)
          failures.set(
            path,
            "The TypeScript binder exhausted its stack on this file",
          );
        else failCompiler(path, compiled.message);
      replaceHost();
      return undefined;
    }
    // A file failed by the syntax phase is absent from the next build.
    if (validate?.(compiled.program, failCompiler)) return undefined;
    // A file whose flow analysis would not return (flow.ts) fails before
    // any checker query reaches it, and the program is built without it.
    if (failNonReturning(compiled.program)) return undefined;
    const failedWarm = warmProgram(compiled.program, compiled.checker);
    if (failedWarm === undefined) return compiled;
    // The compiler threw while checking this file: the checker is
    // untrustworthy; the file fails and the program is built without it.
    if (!failedWarm.limit) {
      const blamed = failedWarm.blame;
      failCompiler(
        blamed !== undefined && captured.has(blamed) ? blamed : failedWarm.path,
        failedWarm.message,
      );
      return undefined;
    }
    if (fullWarmup) warmSkip.add(failedWarm.path);
    fullWarmup = true;
    warmed.clear();
    return undefined;
  };
  const build = (): { program: ts.Program; checker: ts.TypeChecker } => {
    for (;;) {
      const built = buildOnce();
      if (built) return built;
    }
  };
  let current: ReturnType<typeof build> | undefined = build();
  const session: Session = {
    get program() {
      return current!.program;
    },
    get checker() {
      return current!.checker;
    },
    get host() {
      return host;
    },
    failures,
    rebuilds: 0,
    rebuild() {
      const broadened = !fullWarmup;
      fullWarmup = true;
      session.rebuilds++;
      warmed.clear();
      // The old program is not needed while the next one is built.
      current = undefined;
      current = build();
      return broadened;
    },
    drop(path, message) {
      failCompiler(path, message);
      session.rebuilds++;
      current = undefined;
      current = build();
    },
    get drops() {
      return compilerFailures;
    },
  };
  return session;
}
