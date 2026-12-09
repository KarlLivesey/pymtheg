// SPDX-License-Identifier: MIT
/** A watch of the design folder vouching, to reads in its own process, that
 * the folder has not changed since a full read check found the store
 * holding it, so a read need not stat every file again. Reads only: a
 * write checks the folder in full under the design lock, always.
 *
 * A read is vouched for only when all of these hold; any doubt is a full
 * check, as without a watch:
 *  - the watch watches, has handled every notice it had and its last load
 *    was not refused (its `word`), with the count of notices a full read
 *    check started and ended with, no more than `vouchLifetimeMs` ago;
 *  - every folder it watches is still the folder its watch was set on (its
 *    device and inode): a folder replaced at a path is not watched, so
 *    reads check in full until it is watched again;
 *  - the store holds exactly the folder digest that check found, under this
 *    release's load rule, with no write or load under way.
 * A read may lag an edit outside until the watch's notice of it arrives;
 * when a notice is lost (a full kernel event queue, which Node does not
 * report), by at most `vouchLifetimeMs`. */
import { join } from "node:path";
import { folderIdentity } from "../shared/file-stat.js";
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

/** How long a full read check vouches for reads at most. */
export const vouchLifetimeMs = 5000;

/** The watch's word: its count of notices and the identity of each folder
 * it watches (by path in the design folder, "" for the folder itself),
 * while it can vouch (watching, every notice handled, its last load not
 * refused); null when it cannot. */
export type FolderWord = () => {
  notices: number;
  folders: ReadonlyMap<string, string>;
} | null;

interface Vouch {
  word: FolderWord;
  verified: { notices: number; at: number; digest: string } | null;
}
const vouches = new Map<string, Vouch>();

/** The clock a vouch's age is read from: monotonic, set by tests. */
let clock = () => performance.now();
/** Sets the vouches' clock; returns the function that puts it back. */
export function setVouchClock(now: () => number): () => void {
  const before = clock;
  clock = now;
  return () => {
    clock = before;
  };
}

/** Lets `word` vouch for reads of `root` in this process; returns the
 * function that withdraws it. */
export function vouchForReads(root: string, word: FolderWord): () => void {
  const vouch: Vouch = { word, verified: null };
  vouches.set(root, vouch);
  return () => {
    if (vouches.get(root) === vouch) vouches.delete(root);
  };
}

/** The watch's count of notices when it can vouch and every folder it
 * watches is still the one its watch was set on; null otherwise. */
function watched(root: string, word: FolderWord): number | null {
  const now = word();
  if (!now || !now.folders.has("")) return null;
  const top = join(root, designFolder);
  for (const [path, identity] of now.folders)
    if (folderIdentity(path ? join(top, path) : top) !== identity) return null;
  return now.notices;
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
    clock() - verified.at < vouchLifetimeMs &&
    watched(root, vouch.word) === verified.notices &&
    heldDigest(root) === verified.digest
  );
}

/** Runs a full read check of `root` and, when it ends well with the watch
 * vouching the same count from its start to its end and the store holding
 * the digest it checked, records that for later reads. */
export async function verifying<T>(
  root: string,
  check: () => Promise<T>,
): Promise<T> {
  const vouch = vouches.get(root);
  if (!vouch) return check();
  const notices = watched(root, vouch.word),
    at = clock();
  vouch.verified = null;
  const result = await check();
  const digest = heldDigest(root);
  if (
    notices !== null &&
    digest !== null &&
    watched(root, vouch.word) === notices &&
    vouches.get(root) === vouch
  )
    vouch.verified = { notices, at, digest };
  return result;
}
