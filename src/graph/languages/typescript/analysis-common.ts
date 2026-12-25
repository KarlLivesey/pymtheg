// SPDX-License-Identifier: MIT
// What the TypeScript module's analysis files share: its version, counters,
// options, compiler-failure wording and small program readings.
import ts from "typescript";
import { COMPILER_FAILURE } from "./module-claims.js";
import type { LanguageModule } from "../../types.js";
import type { ProjectGroup } from "./project.js";

export {
  COMPILER_FAILURE,
  injectedExtractionFaults,
  MODULE_VERSION,
  statistics,
} from "./module-claims.js";

/** What the module's `analyze` is given. */
export type AnalyzeContext = Parameters<
  NonNullable<LanguageModule["analyze"]>
>[0];

/** Program rebuilds per file after checker stack overflows before giving up. */
export const MAX_LIMIT_RETRIES = 25;
/** Program rebuilds per project before the remaining files are not analysed. */
export const MAX_PROGRAM_REBUILDS = 200;
export const compilerFailure = (error: unknown) =>
  `${COMPILER_FAILURE}: ${error instanceof Error ? error.message : String(error)}`;
/** The compiler's own assertion failures (`Debug.fail`, `Debug.assert`). */
export const isCompilerAssertion = (error: unknown) =>
  error instanceof Error && error.message.startsWith("Debug Failure");
/**
 * What a module instance is given besides its input. Only tests pass any:
 * a module made with none behaves exactly as the default export.
 */
export interface TypeScriptModuleOptions {
  /** The program budget in characters (project.ts; MAX_PROGRAM_SOURCE otherwise). */
  programCharacters?: number;
  /** Called before every checker call the module makes; may throw. */
  checkerFault?: (method: string, node: ts.Node | undefined) => void;
  /** Called before each file's syntax-phase check; may throw. */
  syntaxFault?: (path: string) => void;
  /**
   * Test only (C-38): a scoped analysis skips the ordinary and receiver surface comparisons and
   * keeps other files' stored results as they are, so the equality tests
   * can show that each comparison is needed.
   */
  trustSurface?: boolean;
  /**
   * Test only, until edits are analysed by it: given the files that an edit
   * others see touches by its declarations (touched-files.ts), undefined
   * where that does not tell. The edit is analysed as without it.
   */
  touched?: (files: ReadonlySet<string> | undefined) => void;
}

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
