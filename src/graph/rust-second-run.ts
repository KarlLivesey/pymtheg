// SPDX-License-Identifier: MIT
/**
 * Rust code behind features that are off: what a second toolchain run, with
 * every feature on, would need, and what is said about it.
 */
import type { ToolchainModuleState } from "./command-toolchain.js";

/** Fewer links than this do not make a second run worth its cost. */
const WORTH_A_RUN = 200;

/**
 * The memory a second run needs, from what rust-analyzer took in the first.
 * Measured on five projects of 1.5 to 15 GB: its own peak was 1.01 to 1.14
 * times the first one's, and twice on one whose features bring in many
 * packages. All its processes together took 0.7 to 0.8 GB more than the
 * first peak, and 2.7 GB more there.
 */
export const secondRunBytes = (peakBytes: number) => 1.2 * peakBytes + 3e9;

const gigabytes = (bytes: number) =>
  `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;

/**
 * One sentence or two for a person, or nothing: too few links wait, or the
 * settings say `false`, which is an answer already.
 */
export function secondRunNote(
  rust: ToolchainModuleState | undefined,
  setting: boolean | undefined,
  usableBytes: () => number,
): string | undefined {
  const gated = rust?.featureGated;
  if (rust?.state !== "used" || !gated || setting === false) return undefined;
  if (gated.links < WORTH_A_RUN) return undefined;
  const { peakBytes, refused } = rust.secondRun ?? {};
  const waiting = `${gated.links} links are in code behind features that are off.`;
  if (refused !== undefined)
    return `${waiting} A second run cannot look at them: Cargo cannot turn every feature on here (${refused}).`;
  const how = `"rustAllFeatures": true under graph has the next index make a second run for them`;
  if (peakBytes === undefined)
    return `${waiting} ${how}; how much memory it needs is not measured yet.`;
  const needs = secondRunBytes(peakBytes);
  const free = usableBytes();
  return `${waiting} ${how}; it needs about ${gigabytes(needs)} of memory, ${gigabytes(free)} ${free < needs ? "are free, which is too little" : "are free"}.`;
}
