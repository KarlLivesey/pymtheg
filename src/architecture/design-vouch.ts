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
 *    device and inode), and every folder that check read is one of them: a
 *    folder replaced at a path, or made with its notice lost, is not
 *    watched, so reads check in full until it is watched;
 *  - the store holds exactly the folder digest that check found, under this
 *    release's load rule, with no write or load under way.
 * A read may lag an edit outside until the watch's notice of it arrives;
 * when a notice is lost (a full kernel event queue, which Node does not
 * report), by at most `vouchLifetimeMs`, or the length of a full check it
 * shared.
 *
 * A read arriving while a full read check runs may take that check's
 * outcome, result or error, when the watch vouched for the whole time the
 * check ran (`watchedThroughout`): it could vouch when the check started
 * and still can at its end, with no notice since, and every folder the
 * check read is watched as the folder its watch was set on. */
import { join } from "node:path";
import { folderIdentity } from "../shared/file-stat.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { designFolder } from "../storage/layout.js";
import { walkedFolders } from "./design-folder.js";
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
  /** The watch's notices and folders while it watches, whether or not it
   * could vouch now (a load of its own under way, say); null when it does
   * not watch. */
  seen: FolderWord;
  verified: {
    notices: number;
    at: number;
    digest: string;
    /** The folders the check read: each must be watched. */
    folders: ReadonlySet<string>;
  } | null;
  /** Reads vouched for, counted (for tests). */
  skipped: number;
  /** Full read checks run, counted (for tests). */
  checks: number;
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
export function vouchForReads(
  root: string,
  word: FolderWord,
  seen: FolderWord = word,
): () => void {
  const vouch: Vouch = { word, seen, verified: null, skipped: 0, checks: 0 };
  vouches.set(root, vouch);
  return () => {
    if (vouches.get(root) === vouch) vouches.delete(root);
  };
}

/** The watch's count of notices when it can vouch, every folder it watches
 * is still the one its watch was set on, and each of `read` is one of them;
 * null otherwise. */
function watched(
  root: string,
  word: FolderWord,
  read: ReadonlySet<string>,
): number | null {
  const now = word();
  if (!now || !now.folders.has("")) return null;
  for (const path of read) if (!now.folders.has(path)) return null;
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

/** Now, on the clock vouches are aged by. */
export const vouchClock = () => clock();

/** Whether a read of `root` is vouched for: no check needed. */
export function vouched(root: string): boolean {
  const vouch = vouches.get(root);
  const verified = vouch?.verified;
  if (!vouch || !verified) return false;
  const yes =
    clock() - verified.at < vouchLifetimeMs &&
    watched(root, vouch.word, verified.folders) === verified.notices &&
    heldDigest(root) === verified.digest;
  if (yes) vouch.skipped++;
  return yes;
}

/** How many reads of `root` its vouch has spared a check (for tests). */
export const vouchedReads = (root: string) => vouches.get(root)?.skipped ?? 0;

/** How many full read checks of `root` ran under its vouch (for tests). */
export const vouchedChecks = (root: string) => vouches.get(root)?.checks ?? 0;

/** A full read check's outcome, and whether the watch vouched for the
 * whole time it ran. */
export interface Verified<T> {
  outcome: PromiseSettledResult<T>;
  watchedThroughout: boolean;
}

/** Runs a full read check of `root`: whether it ends well or not, says
 * whether the watch vouched the same count from its start to its end with
 * every folder the check read watched; when it ends well so, and the store
 * holds the digest it checked, records that for later reads. */
export async function verifying<T>(
  root: string,
  check: () => Promise<T>,
): Promise<Verified<T>> {
  const vouch = vouches.get(root);
  if (!vouch)
    return { outcome: await settled(check()), watchedThroughout: false };
  vouch.checks++;
  const notices = watched(root, vouch.word, new Set()),
    at = clock(),
    folders = new Set<string>();
  vouch.verified = null;
  const outcome = await settled(walkedFolders.run(folders, check));
  const watchedThroughout =
    notices !== null &&
    folders.size > 0 &&
    watched(root, vouch.word, folders) === notices &&
    vouches.get(root) === vouch;
  if (watchedThroughout && outcome.status === "fulfilled") {
    const digest = heldDigest(root);
    if (digest !== null) vouch.verified = { notices, at, digest, folders };
  }
  return { outcome, watchedThroughout };
}

const settled = <T>(running: Promise<T>): Promise<PromiseSettledResult<T>> =>
  running.then(
    (value) => ({ status: "fulfilled", value }),
    (reason: unknown) => ({ status: "rejected", reason }),
  );

/** Where the watch of `root` stood when a check began: its count of notices
 * and the clock; null when nothing watches it. */
export interface WatchMark {
  notices: number;
  at: number;
}
export function watchMark(root: string): WatchMark | null {
  const vouch = vouches.get(root);
  if (!vouch) return null;
  const notices = watched(root, vouch.seen, new Set());
  return notices === null ? null : { notices, at: clock() };
}

/**
 * Whether the folder is as a check that began at `mark` and read `folders`
 * found it: the watch, watching throughout, noticed nothing since, every
 * folder the check read is still one it watches, and the check began less
 * than `vouchLifetimeMs` ago (a notice lost meanwhile is found as a vouch's
 * would be). A read's check made without the design lock then need not be
 * made again under it.
 */
export function unchangedSince(
  root: string,
  mark: WatchMark & { folders: ReadonlySet<string> },
): boolean {
  const vouch = vouches.get(root);
  return (
    !!vouch &&
    mark.folders.size > 0 &&
    clock() - mark.at < vouchLifetimeMs &&
    watched(root, vouch.seen, mark.folders) === mark.notices
  );
}
