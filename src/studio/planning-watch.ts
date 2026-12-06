// SPDX-License-Identifier: MIT
/** Notices a change to the planning store or the code graph made by any
 * process (Studio, the CLI, the MCP server or auto-sync), so open Studio
 * screens can refresh: link states and built-ness are read from both. Each
 * store is a SQLite file; a commit rewrites the file or its write-ahead log,
 * or an index replaces the file, so the inode, size and modification time of
 * the file and its log identify the stored state. */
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

/** Looks at the stores every `intervalMs` and calls `changed` after each
 * look that finds them different from the previous one. */
export function watchPlanning(
  root: string,
  changed: () => void,
  intervalMs = 1000,
): PlanningWatch {
  const paths = [storagePath(root, "planning"), storagePath(root, "graph")];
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
      const state = (
        await Promise.all(
          paths.flatMap((path) => [fileState(path), fileState(path + "-wal")]),
        )
      ).join("|");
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
