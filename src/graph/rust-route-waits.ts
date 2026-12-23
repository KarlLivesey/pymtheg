// SPDX-License-Identifier: MIT
// Apart from command-toolchain.ts, whose toolchains the CLI's main thread
// does not load.
import type { ToolchainModuleState } from "./command-toolchain.js";

/**
 * Whether an index has more of the Rust route to run: its default pass, or
 * then the second one. Each index runs one and stores its answers.
 */
export const rustRouteWaits = (
  rust: Pick<ToolchainModuleState, "state" | "allFeatures"> | undefined,
): boolean => rust?.state === "stale" || rust?.allFeatures?.state === "pending";
