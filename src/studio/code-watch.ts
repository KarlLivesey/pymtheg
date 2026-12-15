// SPDX-License-Identifier: MIT
/** Notices a new code index revision, written by any process (auto-sync, an
 * MCP or CLI index), so open Studio screens refresh code-link states and
 * graph views. The graph store keeps a write-ahead log, so a commit changes
 * the log file before the store file: the two files' size, time and inode
 * show that something was written, and the store's revision (C-62's index
 * sequence) with whether an index run is unfinished whether the graph
 * changed. A run advances the revision when it starts writing; its last
 * write, which ends the run, does not always (an index that cannot publish
 * a completion, such as one with an unreadable file), so a screen refreshed
 * only on the revision would keep what it read mid-run. */
import { stat } from "node:fs/promises";
import { storagePath } from "../storage/local.js";
import * as graphStore from "../graph/store.js";

export interface CodeWatch {
  timer: NodeJS.Timeout;
  /** The files' last observed state; null before the first look. */
  seen: string | null;
  /** The first look, which takes the state later looks compare with: a
   * client served before it ends could miss an index made meanwhile. */
  ready: Promise<void>;
  /** The revision and run state last read, as one key. */
  read: string | null;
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

interface IndexState {
  revision: number;
  unfinished: boolean;
}

function revisionOf(path: string): IndexState | null {
  try {
    const store = graphStore.openSqliteGraphStore(path, undefined, {
      readOnly: true,
    });
    try {
      return graphStore.readCommandSnapshot(store, () => ({
        revision: graphStore.indexRevision(store),
        unfinished: graphStore.unfinishedIndexRun(store),
      }));
    } finally {
      graphStore.close(store);
    }
  } catch {
    // No index yet, or one being created: no revision to show.
    return null;
  }
}

/** Looks at the graph store every `intervalMs` and calls `changed` with the
 * revision each time the revision or the run state changes. */
export function watchCode(
  root: string,
  changed: (state: IndexState) => void,
  intervalMs = 1000,
): CodeWatch {
  const path = storagePath(root, "graph");
  const watch: CodeWatch = {
    timer: setInterval(() => void look(), intervalMs),
    seen: null,
    ready: Promise.resolve(),
    read: null,
    checking: false,
  };
  watch.timer.unref();
  watch.ready = look();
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
      const now = revisionOf(path);
      const read = now && `${now.revision}|${now.unfinished}`;
      if (!now || read === watch.read) return;
      watch.read = read;
      if (!first) changed(now);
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
