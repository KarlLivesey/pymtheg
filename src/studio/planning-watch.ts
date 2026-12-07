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
  /** The latest look; each new look starts after it has finished. */
  looking: Promise<void>;
  /** Whether a look is waiting for the one before it. */
  queued: boolean;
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
      // A look already waiting will see this interval's state too.
      if (!watch.queued) void lookPlanning(watch);
    }, intervalMs),
    seen: null,
    looking: Promise.resolve(),
    queued: false,
  };
  watch.timer.unref();
  void lookPlanning(watch);
  return watch;
}

/**
 * Looks at the planning store once, after any look in progress, and resolves
 * when a change it found has been reported. Studio's own writes call this
 * before answering, so their change is announced before the response instead
 * of on a later interval, when a screen would read again for it.
 */
export function lookPlanning(watch: PlanningWatch): Promise<void> {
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

export function stopPlanningWatch(watch: PlanningWatch) {
  clearInterval(watch.timer);
}
