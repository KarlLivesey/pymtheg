// SPDX-License-Identifier: MIT
/** A design write's look at the disk right before it commits. The check it
 * began with may have taken the folder watch's word (design-vouch.ts), so
 * each file the write is about to make, replace or remove is looked at
 * itself (`lookAtTouched`): one that is not as the store holds it was changed
 * outside, and nothing is saved. The write then checks the whole folder and
 * runs once more (`loadDesignTextForWrite`), loading, merging or refusing
 * that change as any other.
 *
 * What is left is the moment between this look and each file's own last look
 * before it is replaced (`heldSave`), which leaves a file changed in it as it
 * is: nothing is awaited between the look and the commit. */
import type { DatabaseSync as Database } from "node:sqlite";
import { ArchitectureConflict } from "./import-merge.js";

/** What a look found: every file as the store holds it, one that is not, or
 * nothing at all, since the store does not hold the folder in a form its files
 * can be compared with (the first save after it was built from the folder,
 * say). The last is no "as held": then only a check of the whole folder tells. */
export type Look = "as held" | "cannot tell" | { changed: string };

/** A design file was changed outside, or none could be looked at with the
 * folder not checked before: nothing of the write was saved. */
export class DesignFileChanged extends ArchitectureConflict {
  constructor(
    /** Null when no file could be looked at. */
    path: string | null,
    /** An earlier transaction of the same write is saved already: it must
     * not run again. */
    readonly partly: boolean,
  ) {
    super(
      `${path === null ? "The design files may have been" : `The design file ${path} was`} changed outside Pymtheg while this was being saved. This change was not saved. Check the current design, then save again.`,
    );
  }
}

interface Looking {
  look: () => Look;
  /** The whole folder was checked as the write began, not vouched for. */
  folderChecked: boolean;
  committed: boolean;
}
const looks = new WeakMap<Database, Looking>();

/** Until the function returned is called, every design write of `db` looks
 * before it commits. */
export function lookBeforeCommits(
  db: Database,
  look: () => Look,
  folderChecked: boolean,
) {
  const looking: Looking = { look, folderChecked, committed: false };
  looks.set(db, looking);
  return () => {
    if (looks.get(db) === looking) looks.delete(db);
  };
}

/** For a transaction that changes the design, right before its COMMIT. */
export function beforeDesignCommit(db: Database) {
  const looking = looks.get(db);
  if (!looking) return;
  const found = looking.look();
  if (found === "cannot tell") {
    if (!looking.folderChecked)
      throw new DesignFileChanged(null, looking.committed);
  } else if (found !== "as held")
    throw new DesignFileChanged(found.changed, looking.committed);
  looking.committed = true;
}
