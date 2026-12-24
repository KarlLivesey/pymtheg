// SPDX-License-Identifier: MIT
// What the TypeScript module states before it loads the compiler: its
// version, the files it claims and its test counters. The module entry
// (index.ts) reads only this file, so a process loads the compiler only
// when it analyses TypeScript or JavaScript (module.ts).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { moduleVersion } from "../module-version.js";

/** Where the compiler is described, and the version that is installed there
 * now: another one can take its place under a running server. */
export const COMPILER_MANIFEST = createRequire(import.meta.url).resolve(
  "typescript/package.json",
);
export const installedCompiler = () =>
  (JSON.parse(readFileSync(COMPILER_MANIFEST, "utf8")) as { version: string })
    .version;
/** The version this program works with. */
export const compilerVersion = installedCompiler();

// The leading number is a readable label; bumping it is no longer required:
// the module version carries a hash of its source (../module-version.ts).
export const MODULE_VERSION = `${moduleVersion("typescript", "101")}+typescript-${compilerVersion}`;

export const denoConfigNames = ["deno.json", "deno.jsonc"] as const;
const denoConfigVariants = ["deno.*.json", "deno.*.jsonc"] as const;
export const denoConfigPatterns = [...denoConfigNames, ...denoConfigVariants];
export const importMapNames = [
  "import_map.json",
  "import-map.json",
  "importMap.json",
  "import_map.jsonc",
  "import-map.jsonc",
] as const;

/** Context patterns; also used to tell a missing base from an uncaptured one. */
export const CONTEXT_PATTERNS = [
  "*tsconfig*.json",
  "*jsconfig*.json",
  // Shared configs in a folder named for them (C-39). Any other file a
  // config's `extends` names is captured by following it (project-follow.ts).
  "**/*tsconfig*/*.json",
  "package.json",
  "pnpm-workspace.yaml",
  ...denoConfigPatterns,
  ...importMapNames,
] as const;

/** Observation counters for tests (programs built, files extracted). Not a correctness input. */
export const statistics = {
  programs: 0,
  extracted: 0,
  reused: 0,
  /** Re-indexes that extracted only the edited file (C-38). */
  scoped: 0,
  /** Programs built to compare an edited file's checker surface (C-38). */
  surfacePrograms: 0,
  /** Why a scoped analysis was not used, by reason (C-38). */
  declined: {} as Record<string, number>,
  /** Model memo entries reused (`ModelMemo`): JS renames, loose import scans. */
  modelMemo: { renames: 0, scans: 0 },
  /** JS files whose names a model took from their outlines' parse. */
  outlinedNames: 0,
  /** Standard library files parsed (libFile). */
  libraryParses: 0,
  /** Files a program took from the last scoped run's kept parses. */
  keptParses: 0,
  /** Sessions renewed after a source-order check (analysis-extract.ts). */
  renewals: 0,
};

/** Where a run's outlines leave the `ModuleNames` they read, by path, for its
 * full analysis (`runState`). */
export const OUTLINED_NAMES = "typescript.outlined-names";

/**
 * The start of the reason recorded for a file the TypeScript compiler threw
 * on (an assertion such as "Debug Failure. False expression."), followed by
 * the compiler's message.
 */
export const COMPILER_FAILURE =
  "The TypeScript compiler failed while analysing this file";

/**
 * Test hook: extraction of these paths throws, as an internal defect would,
 * so tests can pin how an internal exception is reported. Empty in normal
 * use; nothing in the module adds to it.
 */
export const injectedExtractionFaults = new Set<string>();
