// SPDX-License-Identifier: MIT
/** A watch of the design folder vouching, to reads in its own process, that
 * the folder has not changed since a full read check found the store
 * holding it, so a read need not stat every file again. Reads only: a
 * write checks the folder in full under the design lock, always.
 *
 * A read is vouched for only when all of these hold; any doubt is a full
 * check, as without a watch:
 *  - the watch watches, has handled every notice it had and its last load
 *    was not refused (its `word`, the count of its notices), and that count
 *    is the one a full read check started and ended with;
 *  - the design folder is the same folder (its device and inode): a folder
 *    replaced or removed whole is not watched by the old folder's watch;
 *  - the store holds exactly the folder digest that check found, under this
 *    release's load rule, with no write or load under way.
 * A read may lag an edit outside until the watch's notice of it arrives,
 * as the planning watch's screens do. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, storagePath } from "../storage/local.js";
import { designFolder } from "../storage/layout.js";
import {
  dirty,
  heldRule,
  loadRule,
  loading,
  writing,
  written,
} from "./design-marks.js";

/** The count of a watch's notices while it can vouch (watching, every
 * notice handled, its last load not refused); null when it cannot. */
export type FolderWord = () => number | null;

interface Verified {
  notices: number;
  folder: string;
  digest: string;
}
interface Vouch {
  word: FolderWord;
  verified: Verified | null;
}
const vouches = new Map<string, Vouch>();

/** Lets `word` vouch for reads of `root` in this process; returns the
 * function that withdraws it. */
export function vouchForReads(root: string, word: FolderWord): () => void {
  const vouch: Vouch = { word, verified: null };
  vouches.set(root, vouch);
  return () => {
    if (vouches.get(root) === vouch) vouches.delete(root);
  };
}

/** The design folder's identity (device and inode); null when missing. */
function folderIdentity(root: string): string | null {
  try {
    const info = lstatSync(join(root, designFolder), { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}` : null;
  } catch {
    return null;
  }
}

/** The folder digest the store holds with no write or load under way,
 * under this release's load rule; null otherwise (or with no store). */
function heldDigest(root: string): string | null {
  try {
    const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
    try {
      const marks = new Map(
        db
          .prepare("SELECT key,value FROM meta WHERE key IN (?,?,?,?,?)")
          .all(written, dirty, loading, writing, heldRule)
          .map((r) => [String(r.key), String(r.value)]),
      );
      return marks.size === 2 && marks.get(heldRule) === loadRule
        ? (marks.get(written) ?? null)
        : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Whether a read of `root` is vouched for: no check needed. */
export function vouched(root: string): boolean {
  const vouch = vouches.get(root);
  const verified = vouch?.verified;
  if (!vouch || !verified) return false;
  return (
    vouch.word() === verified.notices &&
    folderIdentity(root) === verified.folder &&
    heldDigest(root) === verified.digest
  );
}

/** Runs a full read check of `root` and, when it ends well with the
 * watch's word unchanged from its start to its end, the same folder and
 * the store holding the digest it checked, records that for later reads. */
export async function verifying<T>(
  root: string,
  check: () => Promise<T>,
): Promise<T> {
  const vouch = vouches.get(root);
  if (!vouch) return check();
  const notices = vouch.word(),
    folder = folderIdentity(root);
  vouch.verified = null;
  const result = await check();
  const digest = heldDigest(root);
  if (
    notices !== null &&
    folder !== null &&
    digest !== null &&
    vouch.word() === notices &&
    folderIdentity(root) === folder &&
    vouches.get(root) === vouch
  )
    vouch.verified = { notices, folder, digest };
  return result;
}
