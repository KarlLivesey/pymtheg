// SPDX-License-Identifier: MIT
/** The marks a store keeps in its meta table about the design folder
 * (design-sync.ts): the digest of the text it last wrote or loaded, whether
 * a write is under way, and the manifest of the folder it holds. */
import { beginImmediate, withWriteLock } from "../storage/write-lock.js";
import {
  manifestOf,
  stateDigest,
  writeManifest,
  type FolderState,
  type Manifest,
} from "./design-folder.js";
import { forgetDesignChanges, tracksDesignChanges } from "./design-next.js";
import { storeActiveRevisionId, type ArchitectureStore } from "./store.js";

export const written = "design-text",
  /** Set when the folder was held with its recorded changes tracked. */
  tracked = "design-text-tracked",
  /** The native plan's hash when the folder was last held by a save. */
  heldPlan = "design-text-plan",
  dirty = "design-text-dirty",
  loading = "design-text-loading",
  writing = "design-text-writing",
  /** The store revision whose design the folder held when it was last
   * written or loaded. */
  writtenRevision = "design-text-revision";

export function meta(store: ArchitectureStore, key: string) {
  const value = store.db
    .prepare("SELECT value FROM meta WHERE key=?")
    .get(key)?.value;
  return typeof value === "string" ? value : undefined;
}
/** Sets (string) or clears (null) meta values, plus `also` in the same transaction. */
export async function setMeta(
  store: ArchitectureStore,
  values: Record<string, string | null>,
  also?: () => void,
) {
  await withWriteLock(store.db, () => {
    beginImmediate(store.db);
    try {
      also?.();
      for (const [key, value] of Object.entries(values))
        if (value === null)
          store.db.prepare("DELETE FROM meta WHERE key=?").run(key);
        else
          store.db
            .prepare(
              "INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            )
            .run(key, value);
      store.db.exec("COMMIT");
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
  });
}

/** Marks a design write as started: until its text is written, the next
 * command compares the store with the folder. */
export async function markDesignWrite(store: ArchitectureStore) {
  if (meta(store, dirty) === undefined) await setMeta(store, { [dirty]: "1" });
}

/** Records the folder's state as this store's: its digest and manifest,
 * and the tracked changes it now holds (`seen`). */
export function holdFolder(
  store: ArchitectureStore,
  previous: Manifest,
  state: FolderState,
  seen: readonly string[],
  also: Record<string, string | null> = {},
) {
  return setMeta(
    store,
    {
      [written]: stateDigest(state),
      [writtenRevision]: storeActiveRevisionId(store) ?? null,
      [dirty]: null,
      [tracked]: tracksDesignChanges(store.db) ? "1" : null,
      ...also,
    },
    () => {
      writeManifest(store.db, previous, manifestOf(state));
      forgetDesignChanges(store.db, seen);
    },
  );
}
