// SPDX-License-Identifier: MIT
/** Notices a change to the planning store made by any process (Studio, the
 * CLI or the MCP server), so open Studio screens can refresh. The store is
 * one SQLite file written in rollback-journal mode, so every commit rewrites
 * it: its size, modification time and inode identify the stored state. */
import { stat } from "node:fs/promises";
import { storagePath } from "../storage/local.js";

export interface PlanningWatch {
  path: string;
  changed: () => Promise<void> | void;
  timer: NodeJS.Timeout;
  /** The last observed file state; null before the first look. */
  seen: string | null;
  /** The first look, which takes the state later looks compare with: a
   * client served before it ends could miss a change made meanwhile. */
  ready: Promise<void>;
  /** The latest look; each new look starts after it has finished. */
  looking: Promise<void>;
  /** Whether a look is waiting for the one before it. */
  queued: boolean;
  /** Studio's own writes running: the interval does not look meanwhile. */
  writes: number;
}

async function fileState(path: string) {
  try {
    const s = await stat(path, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw error;
  }
}

/** Looks at the planning store every `intervalMs` and calls `changed` after
 * each look that finds it different from the previous one. */
export function watchPlanning(
  root: string,
  changed: () => Promise<void> | void,
  intervalMs = 1000,
): PlanningWatch {
  const watch: PlanningWatch = {
    path: storagePath(root, "planning"),
    changed,
    timer: setInterval(() => {
      // A look already waiting will see this interval's state too; a write
      // of Studio's own looks when it ends.
      if (!watch.queued && !watch.writes) void lookPlanning(watch);
    }, intervalMs),
    seen: null,
    ready: Promise.resolve(),
    looking: Promise.resolve(),
    queued: false,
    writes: 0,
  };
  watch.timer.unref();
  watch.ready = lookPlanning(watch);
  return watch;
}

/**
 * Looks at the planning store once, after any look in progress, and resolves
 * when a change it found has been reported. Studio's own writes call this
 * before answering, so their change is announced before the response instead
 * of on a later interval, when a screen would read again for it.
 */
function lookPlanning(watch: PlanningWatch): Promise<void> {
  watch.queued = true;
  const look = watch.looking.then(async () => {
    watch.queued = false;
    try {
      const state = await fileState(watch.path);
      const previous = watch.seen;
      watch.seen = state;
      if (previous !== null && previous !== state) await watch.changed();
    } catch {
      // An unreadable store is reported by the reads that need it.
    }
  });
  watch.looking = look;
  return look;
}

/**
 * Holds the interval's looks while one of Studio's own writes or loads
 * runs, so the commits it makes on the way are not announced one by one,
 * each making open screens read again. The returned `settle` ends the hold
 * and, once no other hold is outstanding, looks once, announcing the
 * change; calling it again waits for that. While another hold runs (a load
 * in a child, say), its own settle announces what both changed: a look now
 * could announce that load part way.
 */
export function holdPlanning(watch: PlanningWatch): () => Promise<void> {
  watch.writes++;
  let settled: Promise<void> | null = null;
  return () =>
    (settled ??= (async () => {
      watch.writes--;
      if (!watch.writes) await lookPlanning(watch);
    })());
}

export function stopPlanningWatch(watch: PlanningWatch) {
  clearInterval(watch.timer);
}
