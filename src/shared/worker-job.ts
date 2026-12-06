// SPDX-License-Identifier: MIT
import { parentPort, workerData } from "node:worker_threads";
/**
 * The job of a worker started by `startWorker`: from its start data, or, for
 * a pre-started spare, from the first message it receives.
 */
export async function workerJob<T>(): Promise<T> {
  const data = workerData as { job?: T; spare?: true };
  if (!data.spare) return data.job as T;
  return await new Promise<T>((resolve) =>
    parentPort!.once("message", (message: { job: T }) => resolve(message.job)),
  );
}
