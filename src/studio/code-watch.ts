// SPDX-License-Identifier: MIT
/** Notices a new code index revision, written by any process (auto-sync, an
 * MCP or CLI index), so open Studio screens refresh code-link states and
 * graph views. The graph store keeps a write-ahead log, so a commit changes
 * the log file before the store file: the two files' size, time and inode
 * show that something was written, and the store's revision (C-62's index
 * sequence) whether the graph changed. */
import { stat } from "node:fs/promises";
import { storagePath } from "../storage/local.js";
import * as graphStore from "../graph/store.js";

export interface CodeWatch {
  timer: NodeJS.Timeout;
  /** The files' last observed state; null before the first look. */
  seen: string | null;
  revision: number | null;
  checking: boolean;
}

async function fileState(path: string): Promise<string> {
  try {
    const s = await stat(path, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw error;
  }
}

function revisionOf(path: string): number | null {
  try {
    const store = graphStore.openSqliteGraphStore(path, undefined, {
      readOnly: true,
    });
    try {
      return graphStore.indexRevision(store);
    } finally {
      graphStore.close(store);
    }
  } catch {
    // No index yet, or one being created: no revision to show.
    return null;
  }
}

/** Looks at the graph store every `intervalMs` and calls `changed` with each
 * new revision it finds. */
export function watchCode(
  root: string,
  changed: (revision: number) => void,
  intervalMs = 1000,
): CodeWatch {
  const path = storagePath(root, "graph");
  const watch: CodeWatch = {
    timer: setInterval(() => void look(), intervalMs),
    seen: null,
    revision: null,
    checking: false,
  };
  watch.timer.unref();
  void look();
  return watch;
  async function look() {
    if (watch.checking) return;
    watch.checking = true;
    try {
      const state =
        (await fileState(path)) + "|" + (await fileState(`${path}-wal`));
      if (state === watch.seen) return;
      const first = watch.seen === null;
      watch.seen = state;
      const revision = revisionOf(path);
      if (revision === null || revision === watch.revision) return;
      watch.revision = revision;
      if (!first) changed(revision);
    } catch {
      // An unreadable store is reported by the reads that need it.
    } finally {
      watch.checking = false;
    }
  }
}

export function stopCodeWatch(watch: CodeWatch): void {
  clearInterval(watch.timer);
}
