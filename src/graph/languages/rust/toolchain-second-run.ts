// SPDX-License-Identifier: MIT
/**
 * What the first run learns for a second one with every feature on
 * (toolchain-all-features.ts): how much memory rust-analyzer took, and
 * whether Cargo can turn every feature on with the packages already here.
 * Both are kept with the first run's index.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { runProcess } from "../../../backends/process.js";
import type { Metadata } from "./toolchain-cargo.js";
import type { RunOptions } from "./toolchain-cargo-run.js";
import { cancelled, firstLine } from "./toolchain-install.js";

export interface SecondRunFacts {
  /** The most memory rust-analyzer held, in bytes; absent where the system
   * does not say (Windows) and in records from before 0.9.12. */
  peakBytes?: number;
  /** Why Cargo cannot turn every feature on here. */
  refused?: string;
}

/**
 * Follows a process's memory. Linux keeps the highest value itself, so only
 * growth in the last second can be missed; macOS gives the value of the
 * moment. The function returned ends it and gives the most seen: `held` in memory,
 * and `taken` with what stood in a swap file.
 */
export function watchPeak(
  pid: number,
): () => { held?: number; taken?: number } {
  let held = 0;
  let taken = 0;
  const seen = (kilobytes: number, swapped = 0) => {
    if (!(kilobytes > 0)) return;
    held = Math.max(held, kilobytes * 1024);
    taken = Math.max(taken, (kilobytes + swapped) * 1024);
  };
  const read =
    process.platform === "linux"
      ? () => {
          try {
            const status = readFileSync(`/proc/${pid}/status`, "latin1");
            const now = (name: string) =>
              Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(status)?.[1]);
            seen(now("VmHWM"));
            seen(now("VmRSS"), now("VmSwap") || 0);
          } catch {
            // It has ended.
          }
        }
      : process.platform === "darwin"
        ? () => {
            execFile("/bin/ps", ["-o", "rss=", "-p", `${pid}`], (_, out) =>
              seen(Number(out)),
            );
          }
        : undefined;
  if (!read) return () => ({});
  const timer = setInterval(read, 1000);
  timer.unref();
  read();
  return () => {
    clearInterval(timer);
    return held ? { held, taken } : {};
  };
}

/** Whether a package of the project has a feature that is off by itself. */
export const hasOtherFeatures = (metadata: Metadata | undefined): boolean =>
  !!metadata?.packages.some(
    ({ id, features = {} }) =>
      metadata.workspace_members.includes(id) &&
      Object.keys(features).some((name) => name !== "default"),
  );

/**
 * Asks Cargo, which builds and downloads nothing for it, what the second run
 * asks first: every feature on, from the packages already here.
 */
export async function everyFeatureRefused(
  cargo: string,
  buildFor: string,
  options: RunOptions,
  shorten: (text: string) => string,
): Promise<string | undefined> {
  const result = await runProcess(
    cargo,
    [
      ...["metadata", "--format-version", "1", "--offline"],
      ...["--filter-platform", buildFor, "--all-features"],
    ],
    options(),
  );
  cancelled(result);
  return result.kind === "exited" && result.code === 0
    ? undefined
    : firstLine(result, shorten).replace(/^error: /, "");
}
