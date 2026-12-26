// SPDX-License-Identifier: MIT
/** Whether the shared design files hold the store's revision, for a reply that
 * says so. Reads them as they are and loads nothing; while their watch vouches
 * for them they are not walked. Holds a count of the walks, for tests. */
import { realpath } from "node:fs/promises";
import { designFolder } from "../storage/layout.js";
import { findProjectRoot } from "../storage/local.js";
import { storeExists } from "./design-check.js";
import {
  holdsFolder,
  manifestOfHeldDigest,
  readManifest,
  scanDesignFolder,
} from "./design-folder.js";
import {
  dirty,
  meta,
  writing,
  written,
  writtenRevision,
} from "./design-marks.js";
import { renewVouch } from "./design-renew.js";
import { noticesSoFar, readVouch } from "./design-vouch.js";
import {
  type ArchitectureStore,
  closeArchitectureStore,
  openArchitectureStore,
  storeActiveRevisionId,
} from "./store.js";

/** The store's head revision and the revision whose design the shared
 * design files hold, which a design write keeps equal. They differ while a
 * write that committed to the store has not written the files yet (it
 * stopped part way), or when the files were changed outside Pymtheg (a
 * pull, checkout or edit the next design write loads). */
export interface DesignFilesState {
  inSync: boolean;
  storeRevision: string | null;
  /** Null when the files are not a revision of this store's: changed
   * outside it, or not written yet. */
  filesRevision: string | null;
  message?: string;
}

/** Test seam: how many times the design files' state walked the folder. */
export const designFilesHooks = { scans: 0 };

export function designFilesState(
  store: ArchitectureStore,
  /** The project's root (a read-only store does not know it). */
  root: string,
  /** The folder's watch vouches for it as the folder the store last wrote
   * (`designFilesReport`): it is not read. */
  folderHeld = false,
): DesignFilesState {
  const storeRevision = storeActiveRevisionId(store) ?? null;
  // A folder write that stopped part way: the next write or read check
  // finishes it.
  if (meta(store, writing) !== undefined)
    return {
      inSync: false,
      storeRevision,
      filesRevision: meta(store, writtenRevision) ?? null,
      message: `A design write stopped before all the shared design files under ${designFolder} were written; the store is at revision ${storeRevision}. The next design command finishes writing them.`,
    };
  let folder = true,
    outside = false;
  if (!folderHeld) {
    designFilesHooks.scans++;
    const manifest = readManifest(store.db),
      scanned = scanDesignFolder(root, manifest, false);
    folder = !!scanned;
    outside =
      !!scanned &&
      !holdsFolder(
        meta(store, written),
        manifestOfHeldDigest(store.db) ? manifest : null,
        scanned,
      );
  }
  // A store from before the revision was recorded holds the folder it last
  // wrote unless a write is under way.
  const filesRevision =
    !folder || outside
      ? null
      : (meta(store, writtenRevision) ??
        (meta(store, dirty) === undefined ? storeRevision : null));
  if (filesRevision === storeRevision)
    return { inSync: true, storeRevision, filesRevision };
  return {
    inSync: false,
    storeRevision,
    filesRevision,
    message: outside
      ? `The shared design files under ${designFolder} were changed outside Pymtheg since store revision ${storeRevision} was written; the next design write loads them.`
      : `The design store is at revision ${storeRevision}, but the shared design files under ${designFolder} hold ${filesRevision ?? "no revision of it"}; the next design write publishes the store's revision to them.`,
  };
}

/** `{ designFiles }` for a reply, when the project at `root` has a store
 * whose revision its shared design files do not hold; read as they are,
 * without loading the folder. */
export async function designFilesReport(
  root: string,
): Promise<{ designFiles?: DesignFilesState }> {
  if (!(await storeExists(root))) return {};
  const watched = findProjectRoot(await realpath(root));
  await noticesSoFar(watched);
  const store = await openArchitectureStore(root, { readOnly: true });
  try {
    // While the folder's watch vouches it unchanged since a full check found
    // the store holding it (design-vouch.ts), as a read takes that word, it
    // is the folder the store last wrote: it is not walked. Otherwise it is.
    // The word is taken after the last wait, where it is used: a notice the
    // watch received meanwhile withdraws it.
    const vouch = readVouch(watched);
    if (vouch === "renew") renewVouch(watched);
    const state = designFilesState(
      store,
      root,
      vouch === "fresh" || vouch === "renew",
    );
    return state.inSync ? {} : { designFiles: state };
  } finally {
    closeArchitectureStore(store);
  }
}
