// SPDX-License-Identifier: MIT
// Runs the declaration type inventory in an owned worker with a memory cap;
// cancelling terminates the worker.
import { Worker } from "node:worker_threads";
import { declarationTypeInventorySchema } from "./declaration-type-protocol.js";
import type { DeclarationTypeInput } from "./declaration-type-inventory.js";

/** The data the worker receives. */
export interface DeclarationTypeWorkerData {
  root: string;
  inputs: DeclarationTypeInput[];
  warnings: string[];
}
/** A message the worker posts back. */
export type DeclarationTypeWorkerMessage =
  | { kind: "ready" }
  | { kind?: undefined; result: unknown; error?: undefined }
  | { kind?: undefined; error: string; result?: undefined };
export interface DeclarationTypeExecution {
  /** A test's stand-in worker. */
  workerURL?: URL;
  onReady?: () => void;
  /** A test may lower the production 512 MiB cap; it cannot raise it. */
  memoryLimitMb?: number;
}

export function queryDeclarationTypes(
  root: string,
  inputs: DeclarationTypeInput[],
  warnings: string[],
  signal: AbortSignal,
  execution: DeclarationTypeExecution = {},
) {
  signal.throwIfAborted();
  const memoryLimitMb = execution.memoryLimitMb ?? 512;
  if (
    !Number.isInteger(memoryLimitMb) ||
    memoryLimitMb < 64 ||
    memoryLimitMb > 512
  )
    throw Error("Type query memory cap must be between 64 and 512 MiB");
  return new Promise<ReturnType<typeof declarationTypeInventorySchema.parse>>(
    (resolve, reject) => {
      const worker = new Worker(
        execution.workerURL ??
          new URL("./declaration-type-worker.js", import.meta.url),
        {
          workerData: {
            root,
            inputs,
            warnings,
          } satisfies DeclarationTypeWorkerData,
          resourceLimits: { maxOldGenerationSizeMb: memoryLimitMb },
        },
      );
      let finished = false;
      const done = (error: Error | null, value?: unknown) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", abort);
        void worker
          .terminate()
          .then(() => {
            if (error) throw error;
            return declarationTypeInventorySchema.parse(value);
          })
          .then(resolve, reject);
      };
      const abort = () => done(Error("Type query cancelled"));
      worker.on("message", (message: DeclarationTypeWorkerMessage) => {
        if (message.kind === "ready") {
          execution.onReady?.();
          return;
        }
        done(message.error ? Error(message.error) : null, message.result);
      });
      worker.on("error", (error: Error) => done(error));
      worker.on("exit", (code) => {
        if (!finished) done(Error("Type query worker exited " + code));
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    },
  );
}
