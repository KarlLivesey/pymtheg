// SPDX-License-Identifier: MIT
import type { Worker } from "node:worker_threads";
import { startWorker, type SparePool } from "../shared/spare-workers.js";
import type { ProjectIR } from "../semantic/core.js";
import type { GeneratedModel } from "./model.js";
import {
  unresolved,
  type ExploreOptions,
  type SampleOptions,
  type ExploreResult,
} from "./explore.js";
export type ExploreRequest = { model: GeneratedModel; ir?: ProjectIR } & (
  | { method: "exhaustive"; options?: ExploreOptions }
  | { method: "sample"; options: SampleOptions }
);
/** Messages explore-worker.ts posts to the coordinator. */
type ExploreWorkerMessage =
  | { type: "ready" }
  | { type: "result"; result: ExploreResult };
export interface ExploreClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export interface RunExploreOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  clock?: ExploreClock;
  onReady?: () => void;
  /** Pre-started workers of a long-lived process (the MCP server). */
  spares?: SparePool;
}
const realClock: ExploreClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
};
export interface ExploreRunResult {
  result: ExploreResult;
  elapsedMs: number;
}
/** Owns the real CPU worker through termination, including cancellation at readiness. */
export async function runExplore(
  request: ExploreRequest,
  options: RunExploreOptions = {},
): Promise<ExploreRunResult> {
  const clock = options.clock ?? realClock,
    start = clock.now();
  const failure = (completion: ExploreResult["completion"], error?: string) =>
    unresolved(request.model, request.method, completion, error);
  if (options.signal?.aborted)
    return { result: failure("cancelled"), elapsedMs: clock.now() - start };
  // No time budget unless the caller sets one: the work is bounded by the
  // state budget or the sample limits, so the answer never depends on speed.
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0))
    return {
      result: failure("engine_error", "timeoutMs must be finite and >= 0"),
      elapsedMs: clock.now() - start,
    };
  let worker: Worker;
  try {
    worker = startWorker(
      options.spares,
      new URL("./explore-worker.js", import.meta.url),
      {},
      request,
    );
  } catch (error) {
    return {
      result: failure("engine_error", String(error)),
      elapsedMs: clock.now() - start,
    };
  }
  let timer: unknown;
  let cancel: () => void = () => {};
  try {
    const result = await new Promise<ExploreResult>((resolve) => {
      let settled = false;
      const finish = (value: ExploreResult) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      cancel = () => finish(failure("cancelled"));
      worker.on("error", (error) =>
        finish(failure("engine_error", String(error))),
      );
      worker.on("exit", (code) =>
        finish(
          failure("engine_error", `Worker exited without result (${code})`),
        ),
      );
      worker.on("message", (message: ExploreWorkerMessage) => {
        if (settled) return;
        if (message.type === "ready") {
          try {
            options.onReady?.();
          } catch (error) {
            finish(failure("engine_error", String(error)));
          }
          if (!settled) worker.postMessage({ type: "start" });
        } else if (message.type === "result") finish(message.result);
        else finish(failure("engine_error", "Unknown worker message"));
      });
      options.signal?.addEventListener("abort", cancel, { once: true });
      if (timeoutMs !== undefined)
        timer = clock.setTimeout(() => finish(failure("timed_out")), timeoutMs);
      if (options.signal?.aborted) cancel();
    });
    return { result, elapsedMs: clock.now() - start };
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    if (timer !== undefined) clock.clearTimeout(timer);
    await worker.terminate();
  }
}
