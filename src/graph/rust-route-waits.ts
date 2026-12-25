// SPDX-License-Identifier: MIT
// Apart from command-toolchain.ts, whose toolchains the CLI's main thread
// does not load.
import type { ToolchainModuleState } from "./command-toolchain.js";

/**
 * Whether an index has more of the Rust route to run: its default pass, for
 * all or for the folders whose last run was ended from outside, or then the
 * second one. Each index runs one and stores its answers.
 */
export const rustRouteWaits = (
  rust:
    | Pick<ToolchainModuleState, "state" | "allFeatures" | "roots">
    | undefined,
): boolean => firstPassWaits(rust) || rust?.allFeatures?.state === "pending";
/** Whether its default pass does. */
export const firstPassWaits = (
  rust: Pick<ToolchainModuleState, "state" | "roots"> | undefined,
): boolean =>
  rust?.state === "stale" || !!rust?.roots?.some(({ again }) => again);
