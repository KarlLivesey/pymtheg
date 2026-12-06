// SPDX-License-Identifier: MIT
/**
 * A graph command whose store another index run took over (C-62), or whose
 * tree changed while it read it, runs again once that run has finished. The
 * other run is usually auto-sync's daemon syncing the same edits, so an
 * explicit index right after editing is not refused for doing the same work
 * twice. After `takeOverRetries` more attempts the refusal stands.
 */
import { setTimeout as pause } from "node:timers/promises";
import { GraphIndexTakenOver } from "./store-errors.js";
import * as graphStore from "./store.js";

export const takeOverRetries = 2;
/** How long a retry waits for the other run to end. A run still unfinished
 * then (a slow or abandoned one) is taken over by the retry, which is safe
 * (C-62), only more work. */
const otherRunWaitMs = 30_000;
const pollMs = 50;

export async function retryAfterTakeOver<T>(
  storePath: () => Promise<string>,
  run: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof GraphIndexTakenOver) || attempt >= takeOverRetries)
        throw error;
      await otherRunEnded(await storePath(), signal);
    }
  }
}

async function otherRunEnded(path: string, signal: AbortSignal) {
  for (let waited = 0; waited < otherRunWaitMs; waited += pollMs) {
    if (!runUnfinished(path)) return;
    await pause(pollMs, undefined, { signal });
  }
}

function runUnfinished(path: string): boolean {
  try {
    const store = graphStore.openSqliteGraphStore(path, undefined, {
      readOnly: true,
    });
    try {
      return graphStore.unfinishedIndexRun(store);
    } finally {
      graphStore.close(store);
    }
  } catch {
    // Unreadable now: the retry finds out for itself.
    return false;
  }
}
