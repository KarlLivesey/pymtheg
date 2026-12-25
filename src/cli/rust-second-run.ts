// SPDX-License-Identifier: MIT
// The Rust run with every feature on, in the process its watcher started
// (mcp/rust-second-run.ts). It starts only when the stored answers are
// complete and the memory is there, and ends itself when that runs low.
import type {
  GraphProgress,
  GraphRequest,
  GraphResponse,
} from "../graph/commands.js";
import {
  beginSecondRun,
  keepSecondRunTries,
  memoryLeftFree,
  publishedRust,
} from "../graph/rust-second-run.js";
import { usableMemory } from "../graph/usable-memory.js";
import { runGraphInWorker } from "./graph-runner.js";

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** Answers with the run's response, or the status it was not started for. */
export async function secondRustRun(
  request: GraphRequest,
  signal: AbortSignal,
  usableBytes: () => number = usableMemory,
): Promise<GraphResponse> {
  const status = await runGraphInWorker(
    { ...request, command: "status" },
    { signal },
  );
  const rust = status.toolchain?.rust;
  if (!rust?.secondRunReady || !rust.key || status.staleFiles.length)
    return status;
  const { root } = status;
  let { key } = rust;
  const short = new AbortController();
  let watch: ReturnType<typeof setInterval> | undefined;
  let low: string | undefined;
  const look = () => {
    const free = usableBytes();
    const least = memoryLeftFree();
    if (free >= least || low !== undefined) return;
    low = `it was stopped with ${gigabytes(free)} of memory left, where ${gigabytes(least)} are to stay free`;
    short.abort();
  };
  // Only while the toolchain works: nothing is written until it is done, so
  // ending the run there leaves the stored answers as they were.
  const progress = ({ phase, module, done, total }: GraphProgress) => {
    const working = phase === "analyze" && module === "rust" && done < total;
    if (working) watch ??= setInterval(look, 1000);
    else if (phase !== "notice") {
      clearInterval(watch);
      watch = undefined;
    }
  };
  let takeBack: (() => void) | undefined;
  try {
    for (let first = true; ; first = false) {
      takeBack = beginSecondRun(root, key);
      const response = await runGraphInWorker(
        { ...request, command: "index", rustSecondRun: true },
        { signal: AbortSignal.any([signal, short.signal]), progress },
      );
      const now = response.toolchain?.rust;
      const second = now?.allFeatures;
      if (second?.state === "used") keepSecondRunTries(root, undefined);
      else if (second)
        keepSecondRunTries(root, {
          key,
          begun: 0,
          reason: second.reason ?? second.state,
        });
      else if (now?.key !== key) {
        // The tools have changed, or files: that was another run.
        takeBack();
        if (first && now?.key && now.secondRunReady) {
          key = now.key;
          continue;
        }
      }
      return response;
    }
  } catch (error) {
    // Ended for an edit or with its server, it counts for nothing, unless
    // that left the graph for someone to mend.
    if (signal.aborted && publishedRust(root)) takeBack?.();
    if (low === undefined || signal.aborted) throw error;
    keepSecondRunTries(root, { key, begun: 0, reason: low });
    return status;
  } finally {
    clearInterval(watch);
  }
}
