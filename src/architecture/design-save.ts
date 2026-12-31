// SPDX-License-Identifier: MIT
/** Puts the store's design into the design folder: only the files that
 * differ, and none that was changed outside since, which it says instead
 * ("changed-outside"). Needs an open store; takes the design lock. One that
 * stopped part way is finished by the next. Holds no state. */
import { hashPartsOf } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import {
  type FolderState,
  type Manifest,
  blankState,
  folderDigest,
  mapDigests,
  noManifest,
  readManifest,
  scanDesignFolder,
  stateDigest,
} from "./design-folder.js";
import { asHeld, heldSave } from "./design-held-save.js";
import { withDesignLock } from "./design-lock.js";
import {
  dirty,
  heldPlan,
  holdFolder,
  meta,
  setMeta,
  tracked,
  trackedForm,
  writing,
  written,
} from "./design-marks.js";
import {
  changedNextText,
  digestsOfState,
  fullNext,
  trackDesignChanges,
  trackedChanges,
  tracksDesignChanges,
} from "./design-next.js";
import { refuseInconsistentPlan, texts } from "./design-refuse.js";
import {
  ChangedOutside,
  type DesignText,
  removeStaged,
  writeDesignText,
} from "./design-text.js";
import { dropLoginName } from "./recorded-author.js";
import type { ArchitectureStore } from "./store.js";

/** The folder's digest as stores before per-file digests kept it: written
 * by such a store, it is this store's own text. */
export const wholeTextDigest = (text: DesignText) =>
  hashPartsOf([...text].sort(([a], [b]) => compareText(a, b)).flat());

/** Writes the store's design to the text form after a write. Returns
 * "written", "unchanged", or "changed-outside" when the folder was changed
 * since this store last wrote it and so is not overwritten. */
export function saveDesignText(
  store: ArchitectureStore,
  /** Write over a folder that is an older state of this store's design. */
  force = false,
) {
  // The store is read under the lock, so a writer that saves late writes
  // what the store holds then, never an older state over a newer one.
  return withDesignLock(store.projectRoot, () => save(store, force));
}

async function save(store: ArchitectureStore, force: boolean) {
  const root = store.projectRoot;
  // A write that was killed left its own files beside those it replaced.
  if (meta(store, writing) !== undefined) removeStaged(root);
  // Changes are tracked from before anything is read, and the ones seen
  // now are read first: one another writer records meanwhile stays tracked.
  const isTracked = tracksDesignChanges(store.db);
  if (!isTracked) await setMeta(store, {}, () => trackDesignChanges(store.db));
  const seen = trackedChanges(store.db);
  await dropLoginName(store, isTracked ? seen : null);
  const held = await heldSave(store, seen);
  if (held) return held;
  const manifest = readManifest(store.db);
  // Files unchanged since the manifest are not read.
  let folder = scanDesignFolder(root, manifest, false);
  // The folder this store last wrote or loaded: only what changed since is
  // read and made. Any other folder is compared with the whole design.
  const known = !!folder && stateDigest(folder) === meta(store, written);
  if (!known) await dropLoginName(store, null);
  const next = known
    ? changedNextText(
        store,
        mapDigests(digestsOfState(folder!)),
        meta(store, heldPlan),
        meta(store, tracked) === trackedForm ? seen : null,
      )
    : fullNext(store);
  if (!folder && next.empty) {
    await setMeta(store, { [dirty]: null });
    return "unchanged" as const;
  }
  const digest = folderDigest(next.digests);
  if (folder && !known) {
    // Not the folder this store last wrote or loaded: read in full and
    // checked. A record file the folder holds but does not list is never
    // written over.
    folder = scanDesignFolder(root, noManifest(), true);
    if (folder) {
      const current = texts(folder);
      // A folder this store's own stopped write left part way is finished,
      // never refused as an inconsistent plan; but only when it differs
      // from what the store last held just as that write changes it.
      if (meta(store, writing) === undefined) refuseInconsistentPlan(current);
      else if (!force && !onlyThisWrite(folder, manifest, next.digests))
        return "changed-outside" as const;
      // Text this store never wrote, or changed since it did, is kept; the
      // folder as init leaves it holds no design yet, and a folder write
      // that stopped part way is this store's own.
      if (
        !force &&
        stateDigest(folder) !== digest &&
        stateDigest(folder) !== meta(store, written) &&
        wholeTextDigest(current) !== meta(store, written) &&
        !blankState(folder) &&
        meta(store, writing) === undefined
      )
        return "changed-outside" as const;
    }
  }
  if (folder && stateDigest(folder) === digest) {
    await holdFolder(store, manifest, folder, seen, {
      [writing]: null,
      [heldPlan]: next.plan,
    });
    return "unchanged" as const;
  }
  // Marked first: a stop part way through is finished from the store. One that
  // stopped before may have left some of its files.
  const before = meta(store, writing);
  await setMeta(store, { [writing]: digest });
  try {
    await writeDesignText(
      root,
      next.digests,
      next.textOf,
      folder && digestsOfState(folder),
      (path) => asHeld(root, path, folder?.get(path), new Map()),
    );
  } catch (error) {
    if (!(error instanceof ChangedOutside)) throw error;
    if (!error.partly) await setMeta(store, { [writing]: before ?? null });
    return "changed-outside" as const;
  }
  // The folder now: files left as they were keep their stat; written ones
  // are read at the next check.
  const now: FolderState = new Map();
  for (const [path, fileDigestNow] of next.digests) {
    const kept = folder?.get(path);
    now.set(
      path,
      kept?.digest === fileDigestNow
        ? { digest: kept.digest, stat: kept.stat, modifiedNs: kept.modifiedNs }
        : { digest: fileDigestNow, stat: "", modifiedNs: 0n },
    );
  }
  await holdFolder(store, manifest, now, seen, {
    [writing]: null,
    [heldPlan]: next.plan,
  });
  return "written" as const;
}

/** Whether `folder` differs from the folder the store last held
 * (`held`) only as a write to `next` changes it: each file holds its old or
 * its new bytes, a missing file is one the write removes or creates, and
 * there is no other file. Anything else (a hand edit, a pull) is not the
 * write's to overwrite. */
function onlyThisWrite(
  folder: FolderState,
  held: Manifest,
  next: ReadonlyMap<string, string>,
) {
  for (const [path, file] of folder)
    if (
      file.digest !== held.get(path)?.digest &&
      file.digest !== next.get(path)
    )
      return false;
  for (const path of new Set([...held.keys(), ...next.keys()]))
    if (!folder.has(path) && held.has(path) && next.has(path)) return false;
  return true;
}
