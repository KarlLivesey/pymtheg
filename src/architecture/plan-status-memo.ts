// SPDX-License-Identifier: MIT
/** Answers read from the planning store kept between calls of a long-lived
 * process (Studio, the MCP server), reused only while the store's files
 * show the state they were read from. */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { storagePath } from "../storage/local.js";
import type { ArchitectureStore } from "./store.js";

/**
 * The planning store's stored state as its files show it, taken after a
 * read has checked the design folder: the database file's identity, size,
 * modification time and SQLite change counter (every commit in rollback
 * journal mode advances it), and its write-ahead log's. A frozen copy
 * (`snapshotSource`) is its source's content hash. Null when the files
 * cannot be read: nothing is kept then.
 */
export function storeStateKey(
  root: string,
  store: Pick<ArchitectureStore, "snapshotSource">,
): string | null {
  if (store.snapshotSource) return `copy\u0000${store.snapshotSource.hash}`;
  const path = storagePath(root, "planning");
  try {
    const file = statSync(path, { bigint: true });
    const counter = Buffer.alloc(4);
    const fd = openSync(path, "r");
    try {
      readSync(fd, counter, 0, 4, 24);
    } finally {
      closeSync(fd);
    }
    let wal = "none";
    try {
      const log = statSync(path + "-wal", { bigint: true });
      wal = `${log.ino}:${log.size}:${log.mtimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    return `${file.ino}:${file.size}:${file.mtimeNs}:${counter.readUInt32BE(0)}:${wal}`;
  } catch {
    return null;
  }
}

/** The latest answer of each kind per project: one entry each. */
const kept = new Map<string, { key: string; value: unknown }>();

/** `make()`, or the answer it gave last for this project and `name` while
 * `key` is the same; a null key reads afresh and keeps nothing. */
export function keptAnswer<T>(
  root: string,
  name: string,
  key: string | null,
  make: () => T,
): T {
  const slot = root + "\u0000" + name;
  const found = kept.get(slot);
  if (key !== null && found?.key === key) return found.value as T;
  const value = make();
  if (key === null) kept.delete(slot);
  else kept.set(slot, { key, value });
  return value;
}
