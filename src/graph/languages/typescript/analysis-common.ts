// SPDX-License-Identifier: MIT
// What the TypeScript module's analysis files share: its version, counters,
// options, compiler-failure wording and small program readings.
import ts from "typescript";
import { moduleVersion } from "../module-version.js";
import type { LanguageModule } from "../../types.js";
import { judgeStatistics } from "./judge.js";
import type { ProjectGroup } from "./project.js";
import { taintExhausted } from "./taint.js";

/** What the module's `analyze` is given. */
export type AnalyzeContext = Parameters<
  NonNullable<LanguageModule["analyze"]>
>[0];

// The leading number is a readable label; bumping it is no longer required:
// the module version carries a hash of its source (../module-version.ts).
export const MODULE_VERSION = `${moduleVersion("typescript", "100")}+typescript-${ts.version}`;

/** Observation counters for tests (programs built, files extracted). Not a correctness input. */
export const statistics = {
  programs: 0,
  extracted: 0,
  reused: 0,
  /** Neutral programs built for the differential analysis (untrusted.ts). */
  neutralPrograms: 0,
  neutralExtracted: 0,
  /** Re-indexes that extracted only the edited file (C-38). */
  scoped: 0,
  /** Programs built to compare an edited file's checker surface (C-38). */
  surfacePrograms: 0,
  /** Why a scoped analysis was not used, by reason (C-38). */
  declined: {} as Record<string, number>,
};

/** Program rebuilds per file after checker stack overflows before giving up. */
export const MAX_LIMIT_RETRIES = 25;
/** Program rebuilds per project before the remaining files are not analysed. */
export const MAX_PROGRAM_REBUILDS = 200;
/**
 * The start of the reason recorded for a file the TypeScript compiler threw
 * on (an assertion such as "Debug Failure. False expression."), followed by
 * the compiler's message.
 */
export const COMPILER_FAILURE =
  "The TypeScript compiler failed while analysing this file";
export const compilerFailure = (error: unknown) =>
  `${COMPILER_FAILURE}: ${error instanceof Error ? error.message : String(error)}`;
/** The compiler's own assertion failures (`Debug.fail`, `Debug.assert`). */
export const isCompilerAssertion = (error: unknown) =>
  error instanceof Error && error.message.startsWith("Debug Failure");
/** Sessions whose taint walk reached its budget (see `markTaintExhausted`). */
export const exhaustedSessions = new WeakSet<object>();
/**
 * Records a session whose walk reached its budget. Its own frame reads the
 * checker, so the caller, which rebuilds next, holds no reference to the
 * old program while the new one is built (C-52).
 */
export const noteExhausted = (session: {
  readonly checker: ts.TypeChecker;
}) => {
  if (taintExhausted(session.checker)) exhaustedSessions.add(session);
};
/**
 * What a module instance is given besides its input. Only tests pass any:
 * a module made with none behaves exactly as the default export.
 */
export interface TypeScriptModuleOptions {
  /** The taint walk's step budget (taint.ts; TAINT_BUDGET otherwise). */
  taintSteps?: number;
  /** C-47: the structural judgement's step budget (judge.ts JUDGE_BUDGET). */
  judgeSteps?: number;
  /** C-47: the judge's step budget for a whole program (JUDGE_PROGRAM_BUDGET). */
  judgeProgramSteps?: number;
  /** C-52: the dependence graphs' step budget per query (GRAPH_BUDGET). */
  graphSteps?: number;
  /** C-52: the shared graph step budget per program (GRAPH_PROGRAM_BUDGET). */
  graphProgramSteps?: number;
  /** The program budget in characters (project.ts; MAX_PROGRAM_SOURCE otherwise). */
  programCharacters?: number;
  /** Called before every checker call the module makes; may throw. */
  checkerFault?: (method: string, node: ts.Node | undefined) => void;
  /** Instantiations per warm-up or failed-file walk query (QUERY_INSTANTIATIONS otherwise). */
  checkerInstantiations?: number;
  /** Called before each file's syntax-phase check; may throw. */
  syntaxFault?: (path: string) => void;
  /**
   * Test only (C-38): a scoped analysis skips the ordinary and receiver surface comparisons and
   * keeps other files' stored results as they are, so the equality tests
   * can show that each comparison is needed.
   */
  trustSurface?: boolean;
}

/** Both operations spend budgets shared across the files in a program. */
export const sharedBudgetQueries = () =>
  judgeStatistics.judgements + judgeStatistics.graphQueries;

/** A program's name in `loadedBy`: its config, or its inferred project's name. */
export const groupName = (group: ProjectGroup) =>
  group.config ?? group.name ?? "(inferred)";
/** The name of the program a result's file was extracted in (not for a tie). */
export const resultProgram = (data: {
  project?: string | null;
  inferredProgram?: string;
}) => data.project ?? data.inferredProgram ?? "(inferred)";

/** Whether a bound source file is an ES or CommonJS module, as `moduleKind` reads it. */
export const moduleKindOf = (source: ts.SourceFile | undefined) => {
  const flags = source as
    | (ts.SourceFile & {
        externalModuleIndicator?: unknown;
        commonJsModuleIndicator?: unknown;
      })
    | undefined;
  return !!flags?.externalModuleIndicator || !!flags?.commonJsModuleIndicator;
};

/**
 * Test hook: extraction of these paths throws, as an internal defect would,
 * so tests can pin how an internal exception is reported. Empty in normal
 * use; nothing in the module adds to it.
 */
export const injectedExtractionFaults = new Set<string>();
