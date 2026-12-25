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

/** A design file was changed outside: nothing of the write was saved. */
export class DesignFileChanged extends ArchitectureConflict {
  constructor(
    path: string,
    /** An earlier transaction of the same write is saved already: it must
     * not run again. */
    readonly partly: boolean,
  ) {
    super(
      `The design file ${path} was changed outside Pymtheg while this was being saved. This change was not saved. Check the current design, then save again.`,
    );
  }
}

interface Look {
  /** The first file the open transaction would write over a change. */
  find: () => string | null;
  committed: boolean;
}
const looks = new WeakMap<Database, Look>();

/** Until the function returned is called, every design write of `db` looks
 * before it commits. */
export function lookBeforeCommits(db: Database, find: () => string | null) {
  const look: Look = { find, committed: false };
  looks.set(db, look);
  return () => {
    if (looks.get(db) === look) looks.delete(db);
  };
}

/** For a transaction that changes the design, right before its COMMIT. */
export function beforeDesignCommit(db: Database) {
  const look = looks.get(db);
  if (!look) return;
  const path = look.find();
  if (path !== null) throw new DesignFileChanged(path, look.committed);
  look.committed = true;
}
