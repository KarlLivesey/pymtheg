// SPDX-License-Identifier: MIT
import type { LanguageModule, ToolchainRequest } from "../../types.js";
import { toolInsideCheckout } from "../../../project/local-trust.js";
import { locate } from "./toolchain-install.js";
import type { Json } from "../../types.js";
import { rustRoute } from "./toolchain-route.js";
import { parseRust } from "./parse.js";
import { count } from "../../work.js";
import { runRustPhase } from "./phase-runner.js";
import {
  cargoInputs,
  resolutionInput,
  type RustAnalysisInput,
  type RustRecord,
} from "./index-input.js";
import { rustPhases } from "./index-phases.js";
import { cargoHome, dependencySources } from "./dependency-source.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { withDerivedLocks } from "./cargo-derived-lock.js";
import { moduleVersion } from "../module-version.js";

export {
  analysisInput,
  crateRoots,
  uncertaintyReasons,
  type ToolchainDecisions,
} from "./index-input.js";
export { rustPhases } from "./index-phases.js";

/**
 * The Cargo contexts the phases read, with a lock derived from the local
 * cache beside every workspace root that commits none.
 */
async function rustContexts(
  contextFiles: Parameters<typeof cargoInputs>[0],
  toolchain?: ToolchainRequest,
) {
  // Cargo runs only on the trusted route, never from inside the checkout.
  let cargo;
  if (toolchain) {
    const tools = locate(toolchain.setting, toolchain.environment);
    if (
      !("unavailable" in tools) &&
      !(await toolInsideCheckout(tools.cargo, toolchain.root))
    )
      cargo = { path: tools.cargo, env: toolchain.environment };
  }
  return withDerivedLocks(
    cargoInputs(contextFiles),
    cargoHome(process.env),
    cargo,
  );
}

/** The locked dependency sources the phases may read (docs/decisions.md). */
async function sourcesFor(contexts: ReturnType<typeof cargoInputs>) {
  await prepareDependencyParser();
  return dependencySources(contexts, cargoHome(process.env));
}

const rust: LanguageModule = {
  id: "rust",
  // The leading number is a readable label; bumping it is no longer required.
  version: moduleVersion("rust", "83"),
  extensions: [".rs"],
  contextFiles: [
    "Cargo.toml",
    "Cargo.lock",
    "**/.cargo/config.toml",
    "**/.cargo/config",
  ],
  incrementalAnalysis: true,
  parse: parseRust,
  async analyze({
    projectId,
    files,
    contextFiles,
    signal,
    previousFiles,
    changedContextFiles,
    toolchain,
  }) {
    // C-43: the opt-in toolchain route's answers, joined to the parsed links.
    const route = toolchain
      ? await rustRoute(toolchain, projectId, files, contextFiles)
      : undefined;
    if (!files.length) return [];
    // Only a route that answers this run may run Cargo; a stale or deferred
    // one runs nothing.
    const contexts = await rustContexts(
      contextFiles,
      route ? toolchain : undefined,
    );
    const context: RustAnalysisInput = {
      projectId,
      files: files.map(({ path, module, result }) => {
        const answers = route?.answers.get(path);
        const localAnswers = route?.localAnswers.get(path);
        const libraries = route?.libraryAnswers.get(path);
        const traces = route?.traces.get(path);
        // Design B: the trace rides along, transient, removed by the decision.
        const trace = (index: number) =>
          traces?.has(index)
            ? { tcTrace: traces.get(index) as unknown as Json }
            : {};
        return {
          path,
          module,
          result:
            answers || libraries
              ? {
                  ...result,
                  links: result.links.map((link, index) =>
                    answers?.has(index)
                      ? {
                          ...link,
                          data: {
                            ...((link.data ?? {}) as Record<string, Json>),
                            tc: answers.get(index)!,
                            ...(localAnswers?.has(index)
                              ? { tcLocal: true }
                              : {}),
                            ...trace(index),
                          },
                        }
                      : libraries?.has(index)
                        ? {
                            ...link,
                            data: {
                              ...((link.data ?? {}) as Record<string, Json>),
                              // D24: the toolchain's library answer.
                              tcl: libraries.get(index)! as unknown as Json,
                              ...trace(index),
                            },
                          }
                        : link,
                  ),
                }
              : result,
        };
      }),
      contextFiles: contexts,
      dependencySources: await sourcesFor(contexts),
      ...(route
        ? {
            toolchain: {
              rustAnalyzer: route.rustAnalyzer,
              configuration: route.configuration,
              functionTraces: Object.fromEntries(route.functionTraces),
            },
          }
        : {}),
    };
    // A changed manifest, lockfile or Cargo configuration, and any edit the
    // indexer cannot compare with a previous record, use the full pass. So
    // does the toolchain route (C-27, C-43): its answers come from a full
    // rust-analyzer run of the snapshot.
    if (!toolchain && previousFiles?.size && !changedContextFiles.length) {
      const request = {
        ...context,
        scope: [...previousFiles.keys()],
        previous: [...previousFiles.values()].map(
          ({ path, module, result }) => ({ path, module, result }),
        ),
      };
      const output = signal
        ? await runRustPhase(
            { phase: "analyzeScoped", context: request },
            signal,
          )
        : rustPhases.analyzeScoped(request);
      count("analyze.rust.lookupCuts", output.cuts);
      if (output.scoped) {
        count("analyze.rust.scopedFiles", output.scope.length);
        if (output.isomorphic) count("analyze.rust.isomorphicScopes");
        return {
          files: output.files,
          resolutionFiles: [...output.scope],
          resolution: output.resolution,
        };
      }
      count(`analyze.rust.fullPass.${output.reason}`);
      return output.files;
    }
    const output = signal
      ? await runRustPhase({ phase: "analyze", context }, signal)
      : rustPhases.analyze(context);
    count("analyze.rust.lookupCuts", output.cuts);
    if (toolchain && output.toolchain)
      toolchain.note({
        status: "merged",
        decided: output.toolchain.counts,
        disagreements: output.toolchain.disagreements,
      });
    return output.files;
  },
  async resolve({
    projectId,
    files,
    contextFiles,
    symbols,
    links,
    signal,
    resolutionFiles,
  }) {
    if (!links.length) return [];
    const contexts = await rustContexts(contextFiles);
    if (resolutionFiles) {
      // The scoped analysis proved these decisions with this exact input:
      // every stored record's links and symbols, ordered by the phase.
      // Without declared scoped link kinds the indexer passes whole records.
      const records = files as readonly Partial<RustRecord>[];
      if (records.some((file) => !file.result?.symbols))
        throw Error("Rust scoped resolution needs whole file records");
      const input = {
        ...resolutionInput(
          projectId,
          (records as readonly RustRecord[]).map(
            ({ path, module, result }) => ({ path, module, result }),
          ),
          contexts,
          await sourcesFor(contexts),
        ),
        scope: [...resolutionFiles],
      };
      const output = signal
        ? await runRustPhase({ phase: "resolve", context: input }, signal)
        : rustPhases.resolve(input);
      count("resolve.rust.decisionFiles", resolutionFiles.size);
      count("resolve.rust.lookupCuts", output.cuts);
      if (output.decisionCuts)
        throw Error("Rust scoped resolution met a lookup cycle after analysis");
      return output.result;
    }
    // Parsed drafts and raw source text are not consumed by the resolver.
    const input = {
      projectId,
      contextFiles: contexts,
      dependencySources: await sourcesFor(contexts),
      files: files
        .filter((file) => file.module === "rust")
        .map(({ path, module, result }) => {
          const { status, diagnostics, data } = result;
          return {
            path,
            module,
            result: {
              status,
              diagnostics,
              ...(data === undefined ? {} : { data }),
            },
          };
        }),
      symbols: symbols.filter((symbol) => symbol.module === "rust"),
      links,
    };
    const output = signal
      ? await runRustPhase({ phase: "resolve", context: input }, signal)
      : rustPhases.resolve(input);
    count("resolve.rust.decisionFiles", input.files.length);
    count("resolve.rust.lookupCuts", output.cuts);
    return output.result;
  },
};
export default rust;
