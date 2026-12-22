// SPDX-License-Identifier: MIT
/**
 * The TypeScript and JavaScript module as a registry sees it: its claims and
 * version, with its analysis (module.ts, the TypeScript compiler) loaded the
 * first time it analyses or resolves. Discovering the languages, and every
 * command on a project with no TypeScript or JavaScript, never loads the
 * compiler.
 */
import { parseInWorkers, processesFor } from "../../parse-pool.js";
import type { LanguageModule } from "../../types.js";
import type { TypeScriptModuleOptions } from "./analysis-common.js";
import claims from "./claims.js";
import { MODULE_VERSION, statistics } from "./module-claims.js";
import { targetFiles } from "./link-targets.js";
import { followedConfigs } from "./project-follow.js";

export {
  COMPILER_FAILURE,
  injectedExtractionFaults,
  statistics,
} from "./module-claims.js";
export type { TypeScriptModuleOptions } from "./analysis-common.js";

/**
 * A TypeScript module instance. The default export is `typescriptModule()`;
 * tests pass `hooks` (see TypeScriptModuleOptions) to inject limits and
 * faults without changing any global state.
 */
export function typescriptModule(
  hooks: TypeScriptModuleOptions = {},
): LanguageModule {
  let loaded: ReturnType<typeof analysisOf> | undefined;
  const analysis = () => (loaded ??= analysisOf(hooks));
  return {
    ...claims,
    version: MODULE_VERSION,
    utf16Source: true,
    followContexts: followedConfigs,
    dependencyInputs: true,
    reportsAnalysisPath: true,
    incrementalAnalysis: true,
    // Other files' links are read through their recorded summaries
    // (stored-summary.ts): their records are read without symbols and links.
    lightAnalysisInput: true,
    // A full analysis hands each project's results over as it finishes.
    emitsAnalysisResults: true,
    analyzesApart: true,
    resolutionNeedsFiles: false,
    // Its resolver reads only the symbols its links' target facts name.
    resolutionSymbolFiles: targetFiles,
    // The indexer asks every module, so a project with no TypeScript or
    // JavaScript gets the analysis's own answers to an empty input here:
    // nothing changed, so its stored (no) results are reused, and no link
    // has a target.
    analyze: async (context) => {
      if (
        !context.files.length &&
        !context.changedFiles.length &&
        !context.changedContextFiles.length
      ) {
        statistics.reused++;
        return [];
      }
      return (await analysis()).analyze(context);
    },
    // Its declared symbols and call sites from syntax alone, for a first
    // index's early answers (symbols-declared.ts, the visit's own rules).
    outline: async (source) =>
      (await import("./symbols-declared.js")).outlineSource(source),
    // Parsing every file for them in one thread held a large project's
    // analysis back for as long; the files are independent.
    outlineMany: (sources, size, signal) => {
      const processes = processesFor(size);
      return (
        processes &&
        parseInWorkers(
          new URL("./symbols-declared.js", import.meta.url),
          "outlineSource",
          sources,
          { signal, processes },
        )
      );
    },
    resolve: async (context, linkProgress) =>
      context.links.length
        ? (await analysis()).resolve(context, linkProgress)
        : [],
  };
}
const analysisOf = async (hooks: TypeScriptModuleOptions) =>
  (await import("./module.js")).typescriptAnalysis(hooks);

export default typescriptModule();
