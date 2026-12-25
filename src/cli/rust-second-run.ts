// SPDX-License-Identifier: MIT
// The Rust run with every feature on, then those of the packages below the
// root, in the process their watcher started (mcp/rust-second-run.ts). Each
// starts only when the stored answers are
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
  type FurtherRun,
} from "../graph/rust-second-run.js";
import { settleNested } from "../graph/languages/rust/toolchain-nested.js";
import { toolchainWorkDirectory } from "../project/local-trust.js";
import { usableMemory } from "../graph/usable-memory.js";
import { runGraphInWorker } from "./graph-runner.js";

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** Answers with the last run's response, or the status none was started for. */
export async function secondRustRun(
  request: GraphRequest,
  signal: AbortSignal,
  usableBytes: () => number = usableMemory,
  runGraph = runGraphInWorker,
): Promise<GraphResponse> {
  const status = await runGraph(statusOf(request), { signal });
  if (status.staleFiles.length) return status;
  const after = await furtherRun(
    "features",
    status,
    request,
    signal,
    usableBytes,
    runGraph,
  );
  return await furtherRun(
    "nested",
    after,
    request,
    signal,
    usableBytes,
    runGraph,
  );
}

/** What is there, asked by the process that makes these runs. */
const statusOf = (request: GraphRequest): GraphRequest => ({
  ...request,
  command: "status",
  rustSecondRun: true,
});

const readyFor = (run: FurtherRun, { toolchain }: GraphResponse) =>
  run === "features"
    ? toolchain?.rust?.secondRunReady
    : toolchain?.rust?.nestedReady;

async function furtherRun(
  run: FurtherRun,
  status: GraphResponse,
  request: GraphRequest,
  signal: AbortSignal,
  usableBytes: () => number,
  runGraph: typeof runGraphInWorker,
  others = false,
): Promise<GraphResponse> {
  const rust = status.toolchain?.rust;
  if (!readyFor(run, status) || !rust?.key || signal.aborted) return status;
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
    if (working) watch ??= setInterval(look, 250);
    else if (phase !== "notice") {
      clearInterval(watch);
      watch = undefined;
    }
  };
  let takeBack: (() => void) | undefined;
  const had = usableBytes();
  try {
    for (let first = true; ; first = false) {
      takeBack = beginSecondRun(root, run, key);
      const response = await runGraph(
        {
          ...request,
          command: "index",
          rustSecondRun:
            run === "features" ? true : others ? "nested-others" : run,
        },
        { signal: AbortSignal.any([signal, short.signal]), progress },
      );
      const now = response.toolchain?.rust;
      // A folder that gave no answer is kept as such: none waits then.
      const waiting =
        !now?.nested ||
        now.nested.waiting.length > 0 ||
        now.nested.failed.some(({ had }) => had === 0);
      const second =
        run === "features"
          ? now?.allFeatures
          : waiting
            ? undefined
            : { state: "used", reason: undefined };
      if (second?.state === "used") keepSecondRunTries(root, run, undefined);
      else if (second)
        keepSecondRunTries(root, run, {
          key,
          begun: 0,
          reason: second.reason ?? second.state,
        });
      else if (now?.key !== key) {
        // The tools have changed, or files: that was another run.
        takeBack();
        if (first && now?.key && readyFor(run, response)) {
          key = now.key;
          continue;
        }
      } else if (others) takeBack();
      return response;
    }
  } catch (error) {
    // Ended for an edit or with its server, it counts for nothing, unless
    // that left the graph for someone to mend.
    if (signal.aborted && publishedRust(root)) takeBack?.();
    const short =
      signal.aborted || low === undefined ? undefined : { reason: low, had };
    // A folder that ran out of memory counts by itself (toolchain-nested.ts).
    const stopped =
      run === "nested" && settleNested(toolchainWorkDirectory(root), short);
    if (!short) throw error;
    if (run === "nested") {
      takeBack?.();
      clearInterval(watch);
      // As it is now, with what is waited for. The others go on without that
      // folder once there is room; where none was at work, none would be.
      const now = await runGraph(statusOf(request), { signal });
      return stopped && usableBytes() >= memoryLeftFree()
        ? await furtherRun(
            ...([run, now, request, signal, usableBytes, runGraph] as const),
            true,
          )
        : now;
    }
    keepSecondRunTries(root, run, { key, begun: 0, reason: short.reason });
    return status;
  } finally {
    clearInterval(watch);
  }
}
