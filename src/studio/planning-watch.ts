// SPDX-License-Identifier: MIT
/** Notices a change to the planning store made by any process (Studio, the
 * CLI or the MCP server), so open Studio screens can refresh. The store is
 * one SQLite file written in rollback-journal mode, so every commit rewrites
 * it: its size, modification time and inode identify the stored state. */
import { stat } from "node:fs/promises";
import { storagePath } from "../storage/local.js";

export interface PlanningWatch {
  timer: NodeJS.Timeout;
  /** The last observed file state; null before the first look. */
  seen: string | null;
  checking: boolean;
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
  changed: () => void,
  intervalMs = 1000,
): PlanningWatch {
  const path = storagePath(root, "planning");
  const watch: PlanningWatch = {
    timer: setInterval(() => void look(), intervalMs),
    seen: null,
    checking: false,
  };
  watch.timer.unref();
  void look();
  return watch;
  async function look() {
    if (watch.checking) return;
    watch.checking = true;
    try {
      const state = await fileState(path);
      const previous = watch.seen;
      watch.seen = state;
      if (previous !== null && previous !== state) changed();
    } catch {
      // An unreadable store is reported by the reads that need it.
    } finally {
      watch.checking = false;
    }
  }
}

export function stopPlanningWatch(watch: PlanningWatch) {
  clearInterval(watch.timer);
}
