// SPDX-License-Identifier: MIT
/** The marks a store keeps in its meta table about the design folder
 * (design-sync.ts): the digest of the text it last wrote or loaded, whether
 * a write is under way, and the manifest of the folder it holds. */
import { settledKey } from "../shared/file-stat.js";
import {
  beginImmediate,
  rolledBack,
  withWriteLock,
} from "../storage/write-lock.js";
import {
  heldDigestMark,
  manifestOf,
  readManifest,
  stateDigest,
  writeManifest,
  writeManifestChanges,
  type FolderFile,
  type FolderState,
  type Manifest,
} from "./design-folder.js";
import { readOwn, renderWithOwn, writeOwn } from "./design-own.js";
import {
  forgetDesignChanges,
  trackedChanges,
  tracksDesignChanges,
} from "./design-next.js";
import { storeActiveRevisionId, type ArchitectureStore } from "./store.js";

/** The `tracked` mark of a folder held while design rows, version entries
 * one by one among them, were tracked too ("1" was recorded changes alone,
 * "2" entries by their version: a folder so held is made whole once). */
export const trackedForm = "3";
export const written = heldDigestMark,
  /** Set (to `trackedForm`) when the folder was held with its recorded
   * changes and design rows tracked. */
  tracked = "design-text-tracked",
  /** The native plan's hash when the folder was last held by a save. */
  heldPlan = "design-text-plan",
  dirty = "design-text-dirty",
  loading = "design-text-loading",
  writing = "design-text-writing",
  /** What is still to be saved of a design put together from two changes, as
   * JSON: files and their texts (design-composed.ts). */
  composing = "design-text-composing",
  /** What choices between two changes did not keep and no revision has, as
   * JSON (design-composed.ts). It stays. */
  leftOut = "design-text-left-out",
  /** The store revision whose design the folder held when it was last
   * written or loaded. */
  writtenRevision = "design-text-revision",
  /** The rule (`loadRule`) the folder was held under. */
  heldRule = "design-text-rule",
  /** After a load of a folder not in the form this store writes it (a
   * minified record file, say): the digest of the store's own text of what
   * it loaded, which a later look compares the store with. A folder a write
   * leaves is that text, so a hold clears it. */
  heldRender = "design-text-render",
  /** The folder digest a load read the store's head from. While it is
   * `written` still, no write has changed the folder or the store since,
   * and the head's documents are what parsing that folder gives
   * (design-contained-edit.ts). */
  loadedFolder = "design-text-loaded";
/** How a folder is loaded: a store holding a folder under another rule
 * (an earlier release's) loads it again once, so what that rule read
 * wrongly is read again. Only a load sets it: a folder a write left is
 * checked by the next load, unless it is the first folder the store
 * holds. "2": each record file is checked against the
 * plan schema, and a record without `links` takes its default. */
export const loadRule = "2";

export function meta(store: ArchitectureStore, key: string) {
  const value = store.db
    .prepare("SELECT value FROM meta WHERE key=?")
    .get(key)?.value;
  return typeof value === "string" ? value : undefined;
}
/** Sets (string) or clears (null) meta values, in a transaction the caller
 * holds. */
export function writeMetaValues(
  store: ArchitectureStore,
  values: Record<string, string | null>,
) {
  for (const [key, value] of Object.entries(values))
    if (value === null)
      store.db.prepare("DELETE FROM meta WHERE key=?").run(key);
    else
      store.db
        .prepare(
          "INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(key, value);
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
      writeMetaValues(store, values);
      store.db.exec("COMMIT");
    } catch (error) {
      throw rolledBack(store.db, error);
    }
  });
}

/** Marks a design write as started: until its text is written, the next
 * command compares the store with the folder. */
export async function markDesignWrite(store: ArchitectureStore) {
  if (meta(store, dirty) === undefined) await setMeta(store, { [dirty]: "1" });
}

/** After a design write that failed (refused, or stopped part way): clears
 * the mark `markDesignWrite` set, when the store holds nothing the folder
 * lacks: no folder write under way, its changes tracked and none tracked
 * since the folder was held, and the revision the folder was written at.
 * The folder is never read or written here; otherwise the mark stays for
 * the next command to compare. */
export async function clearFailedWriteMark(
  store: ArchitectureStore,
  signal?: AbortSignal,
) {
  if (meta(store, dirty) === undefined) return;
  await withWriteLock(
    store.db,
    () => {
      beginImmediate(store.db);
      try {
        if (
          meta(store, dirty) !== undefined &&
          meta(store, writing) === undefined &&
          meta(store, tracked) === trackedForm &&
          tracksDesignChanges(store.db) &&
          trackedChanges(store.db).length === 0 &&
          meta(store, writtenRevision) ===
            (storeActiveRevisionId(store) ?? undefined)
        )
          store.db.prepare("DELETE FROM meta WHERE key=?").run(dirty);
        store.db.exec("COMMIT");
      } catch (error) {
        throw rolledBack(store.db, error);
      }
    },
    signal,
  );
}

/** Records the folder's state as this store's: its digest and manifest,
 * and the tracked changes it now holds (`seen`). A file kept in its
 * author's form that the folder holds as before stays so (design-own.ts);
 * with `ownForm` false the folder is the store's own text throughout. */
export function holdFolder(
  store: ArchitectureStore,
  previous: Manifest,
  state: FolderState,
  seen: readonly string[],
  also: Record<string, string | null> = {},
  ownForm = true,
) {
  const digest = stateDigest(state);
  const own = carryOwn(
    store,
    (path) => {
      const file = state.get(path);
      return !!file && previous.get(path)?.digest === file.digest;
    },
    ownForm,
  );
  const render =
    own.kept.size > 0
      ? renderWithOwn(
          Array.from(state, ([path, file]) => [path, file.digest] as const),
          own.kept,
        )
      : null;
  return hold(store, digest, seen, also, own, render, () =>
    writeManifest(store.db, previous, manifestOf(state), digest),
  );
}

/** `holdFolder` for a folder that differs from the one held only in
 * `changes`: each changed path's file, or null when it has none
 * now. `digest` is the folder's digest. */
export function holdFolderChanges(
  store: ArchitectureStore,
  changes: ReadonlyMap<string, FolderFile | null>,
  digest: string,
  seen: readonly string[],
  also: Record<string, string | null> = {},
  /** The files in their author's form as the caller found them in its own
   * walk of the manifest: the entries it no longer keeps, and the folder as
   * the store would write it (null when none is kept). */
  ownHold?: { drop: string[]; render: string | null },
) {
  const now = BigInt(Date.now()) * 1_000_000n;
  const entries = new Map(
    [...changes].map(([path, file]) => [
      path,
      file && {
        digest: file.digest,
        stat: settledKey(file.stat, file.modifiedNs, now),
      },
    ]),
  );
  if (ownHold)
    return hold(
      store,
      digest,
      seen,
      also,
      { kept: new Map(), change: { drop: ownHold.drop } },
      ownHold.render,
      () => writeManifestChanges(store.db, entries, digest),
    );
  const own = carryOwn(store, (path) => !changes.has(path));
  let render: string | null = null;
  if (own.kept.size > 0) {
    // The held manifest with these changes: every file's digest.
    const next = new Map(
      Array.from(readManifest(store.db), ([path, entry]) => [
        path,
        entry.digest,
      ]),
    );
    for (const [path, entry] of entries)
      if (entry) next.set(path, entry.digest);
      else next.delete(path);
    render = renderWithOwn(next, own.kept);
  }
  return hold(store, digest, seen, also, own, render, () =>
    writeManifestChanges(store.db, entries, digest),
  );
}

/** What a hold keeps of the files held in their author's form
 * (design-own.ts): the entries of those it leaves as they were, and how
 * the entries change. None when they do not describe the folder held now
 * (or `ownForm` is false): the folder left is the store's own text. */
interface OwnCarry {
  kept: Map<string, string>;
  change: { all?: boolean; drop?: string[] };
}
function carryOwn(
  store: ArchitectureStore,
  unchanged: (path: string) => boolean,
  ownForm = true,
): OwnCarry {
  const previous = ownForm ? readOwn(store.db, meta(store, written)) : null;
  if (!previous) return { kept: new Map(), change: { all: true } };
  const drop: string[] = [];
  const kept = new Map<string, string>();
  for (const [path, own] of previous)
    if (unchanged(path)) kept.set(path, own);
    else drop.push(path);
  return { kept, change: { drop } };
}

function hold(
  store: ArchitectureStore,
  digest: string,
  seen: readonly string[],
  also: Record<string, string | null>,
  own: OwnCarry,
  /** The folder as the store would write it, when some files are kept in
   * their author's form; null when the folder is the store's own text. */
  render: string | null,
  manifest: () => void,
) {
  return setMeta(
    store,
    {
      [written]: digest,
      [writtenRevision]: storeActiveRevisionId(store) ?? null,
      [dirty]: null,
      [tracked]: tracksDesignChanges(store.db) ? trackedForm : null,
      // The folder as the store would write it: the folder itself, unless
      // some files are kept in their author's form.
      [heldRender]: render,
      // The first folder a store holds is this release's own text.
      ...(meta(store, written) === undefined ? { [heldRule]: loadRule } : {}),
      ...also,
    },
    () => {
      manifest();
      writeOwn(store.db, digest, own.change);
      forgetDesignChanges(store.db, seen);
    },
  );
}
