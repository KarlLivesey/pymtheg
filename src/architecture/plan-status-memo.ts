// SPDX-License-Identifier: MIT
/** Answers read from the planning store kept between calls of a long-lived
 * process (Studio, the MCP server), reused only while the store's files
 * show the state they were read from. */
import { statSync } from "node:fs";
import { storagePath } from "../storage/local.js";
import { projectRoot } from "./code-links-store.js";
import { activeRevisionId } from "./store-records.js";
import type { ArchitectureStore } from "./store.js";

/**
 * The planning store's state as a kept answer is keyed by it, taken after a
 * read has checked the design folder: the database file's identity, size and
 * modification time and its write-ahead log's, from `stat` alone, and the
 * head revision read through the store's own connection (in the caller's
 * read transaction when one is open, so it labels what that transaction
 * reads). Every save of records makes a new revision, so the revision
 * tells a save by another process apart however coarse the file times are;
 * the callers add the marks of anything else they read (the code links').
 * The file is never opened here: closing a second descriptor on it would
 * drop every lock this process holds on it, SQLite's read lock among them.
 * A frozen copy (`snapshotSource`) is its source's file state when copied.
 * Null when the files cannot be read, or the file is not the one the store
 * opened: nothing is kept then.
 */
export function storeStateKey(
  root: string,
  store: Pick<ArchitectureStore, "snapshotSource" | "opened" | "db">,
): string | null {
  if (store.snapshotSource) return `copy\u0000${store.snapshotSource.identity}`;
  const path = storagePath(root, "planning");
  try {
    const file = statSync(path, { bigint: true });
    // The store reads the file it opened: one replaced since (a restore,
    // a checkout) is not what it reads, so its state says nothing of it.
    if (!store.opened || store.opened !== `${file.dev}:${file.ino}`)
      return null;
    let wal = "none";
    try {
      const log = statSync(path + "-wal", { bigint: true });
      wal = `${log.ino}:${log.size}:${log.mtimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    const revision = activeRevisionId(store.db) ?? "";
    return `${file.ino}:${file.size}:${file.mtimeNs}:${wal}\u0000${revision}`;
  } catch {
    return null;
  }
}

/** How many projects keep answers: the most recently used ones. */
export const keptProjectLimit = 4;
/** The latest answer of one kind and the key it was read under. */
type Kept = Map<string, { key: string; value: unknown }>;
/** Per project, most recently used last, the latest answer of each kind. */
const kept = new Map<string, Kept>();

/** Test seam: runs before a kept answer's key is first taken. */
export const keptAnswerHooks: { beforeKey?: () => void } = {};

/** `make()`, or the answer it gave last for this project and `name` while
 * `key()` is the same. The key is taken before and after `make()`: an
 * answer is kept only when nothing changed while it was read, and a null
 * key keeps nothing. `make` is given the answer kept under another key, if
 * any, which it may carry forward only after checking what changed since. */
export function keptAnswer<T>(
  root: string,
  name: string,
  key: () => string | null,
  make: (earlier: T | undefined) => T,
  keep: (value: T) => boolean = () => true,
): T {
  keptAnswerHooks.beforeKey?.();
  const before = key();
  const answers = kept.get(root);
  const found = answers?.get(name);
  if (before !== null && found?.key === before) {
    kept.delete(root);
    kept.set(root, answers!);
    return found.value as T;
  }
  const value = make(found?.value as T | undefined);
  if (before === null || !keep(value) || key() !== before) {
    answers?.delete(name);
    if (answers?.size === 0) kept.delete(root);
    return value;
  }
  kept.delete(root);
  kept.set(
    root,
    (answers ?? (new Map() as Kept)).set(name, { key: before, value }),
  );
  if (kept.size > keptProjectLimit) kept.delete(kept.keys().next().value!);
  return value;
}

/** `keptAnswer` of an answer made asynchronously, under a key that may be
 * read asynchronously: the key is taken before and after `make` settles,
 * and an answer is kept only when it held throughout and `keep` takes it. A
 * failed `make` keeps nothing. */
export async function keptAnswerAsync<T>(
  root: string,
  name: string,
  key: () => string | null | Promise<string | null>,
  make: () => Promise<T>,
  keep: (value: T) => boolean = () => true,
): Promise<T> {
  keptAnswerHooks.beforeKey?.();
  const before = await key();
  const answers = kept.get(root);
  const found = answers?.get(name);
  if (before !== null && found?.key === before) {
    kept.delete(root);
    kept.set(root, answers!);
    return found.value as T;
  }
  const value = await make();
  const held = kept.get(root);
  if (before === null || !keep(value) || (await key()) !== before) {
    held?.delete(name);
    if (held?.size === 0) kept.delete(root);
    return value;
  }
  kept.delete(root);
  kept.set(
    root,
    (held ?? (new Map() as Kept)).set(name, { key: before, value }),
  );
  if (kept.size > keptProjectLimit) kept.delete(kept.keys().next().value!);
  return value;
}

/** Drops what a project keeps: its Studio or agent workspace closed (a
 * command's short-lived service does not, so a write keeps them). Both the
 * root as given and as resolved (`projectRoot`, the key reads use). */
export async function forgetKeptAnswers(root: string) {
  kept.delete(root);
  kept.delete(await projectRoot(root).catch(() => root));
}

/** How many projects keep answers (tests). */
export const keptProjects = () => kept.size;
