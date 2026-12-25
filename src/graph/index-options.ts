// SPDX-License-Identifier: MIT
// The indexer options a graph command derives from its request and the
// project's settings that can change stored results. This file is part of
// every language module's version (scripts/module-hashes.mjs), so a change
// here re-analyses stored files; the settings data the options come from is
// recorded with each completion (commands-settings.ts checkpointSettings).
import type { DependencyAnswer } from "../shared/config.js";
import type { CommandSettings } from "./commands-settings.js";
import type { IndexOptions } from "./indexer.js";

/** Whether the index may download missing Rust dependencies: the run's answer, else the remembered one. */
export const fetchesRustDependencies = (
  answer: DependencyAnswer | undefined,
  remembered: DependencyAnswer | undefined,
): boolean => (answer ?? remembered) !== "no";

export function indexResultOptions(input: {
  /** Only an explicit index asks the package managers online again and retries failures. */
  explicitIndex: boolean;
  rustAnswer: DependencyAnswer | undefined;
  settings: CommandSettings;
  toolchainDirectory: string;
  toolsDirectory: string;
}): IndexOptions {
  const { settings } = input;
  const { toolchains, rustManifest, rustAllFeatures, rustInputs } = settings;
  return {
    fetchDependencies: fetchesRustDependencies(
      input.rustAnswer,
      settings.dependencies?.rust,
    ),
    ...(!input.explicitIndex && {
      refreshDependencies: false,
      retryFailures: false,
    }),
    ...(Object.keys(toolchains).length > 0
      ? {
          toolchains,
          toolchainDirectory: input.toolchainDirectory,
          toolsDirectory: input.toolsDirectory,
          ...(rustManifest === undefined ? {} : { rustManifest }),
          // Not set, a run a server made by itself answers for as long as
          // nothing it read has changed.
          ...(rustAllFeatures === false
            ? {}
            : { rustAllFeatures: rustAllFeatures ?? ("kept" as const) }),
          ...(rustInputs && toolchains.rust !== undefined
            ? { rustInputs }
            : {}),
        }
      : {}),
  };
}
