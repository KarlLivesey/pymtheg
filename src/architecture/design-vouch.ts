// SPDX-License-Identifier: MIT
/** A watch of the design folder vouching, to reads in its own process, that
 * the folder has not changed since a full read check found the store
 * holding it, so a read need not stat every file again. A write takes the
 * same word for the files it leaves alone; those it writes or removes it
 * checks on disk itself, always (`loadDesignTextForWrite`).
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
 * A read may lag an edit outside until the watch's notice of it arrives,
 * unless the vouch's host has it wait for that (`noticesSoFar`: the MCP
 * server; Studio tells its screens of the edit a moment later);
 * when a notice is lost (a full kernel event queue, which Node does not
 * report), by at most twice `vouchLifetimeMs`: a vouch past its lifetime
 * that still holds exactly answers at once while a read-only check off the
 * main thread renews it (`renewVouchWith`), withdrawing it unless the
 * folder is still the store's; past twice its lifetime a read waits for
 * that renewal, or checks in full when none runs (`readVouch`).
 *
 * A read arriving while a full read check runs may take that check's
 * outcome, result or error, when the watch vouched for the whole time the
 * check ran (`watchedThroughout`): it could vouch when the check started
 * and still can at its end, with no notice since, and every folder the
 * check read is watched as the folder its watch was set on. */
import { lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { folderIdentity } from "../shared/file-stat.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { designFolder, designStagingName } from "../storage/layout.js";
import {
  fileDigest,
  folderStats,
  readDesignFile,
  walkedFolders,
} from "./design-folder.js";
import {
  dirty,
  heldRule,
  loadRule,
  loading,
  tracked,
  trackedForm,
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
  /** One watch covers every folder below the folder itself, those made or
   * replaced later too: it holds no identity but the folder's own. */
  recursive: boolean;
} | null;

interface Vouch {
  word: FolderWord;
  /** The watch's notices and folders while it watches, whether or not it
   * could vouch now (a load of its own under way, say); null when it does
   * not watch. */
  seen: FolderWord;
  /** Settles once the watch has noticed every change made before the call;
   * false when it cannot tell. None: reads do not wait for it. */
  caughtUp: () => Promise<boolean>;
  verified: Verification | null;
  /** The vouch a renewal under way replaces: reads it holds for exactly are
   * answered while the renewal runs. */
  renewing: Verification | null;
  /** The renewal under way, one at a time. */
  renewal: Promise<void> | null;
  /** Reads vouched for, counted (for tests). */
  skipped: number;
  /** Files a held save of this process wrote (path in the design folder →
   * the digest written, or null when removed), whose notices are its own
   * while the file still holds that (`ownNotice`). Dropped at the next full
   * check, when a notice finds the file otherwise, when a later save
   * writes the path, and with the vouch. */
  own: Map<string, string | null>;
  /** The folder digest the save that registered them left the store
   * holding: they are its own only while the store holds it still. */
  ownFolder: string | null;
  /** The paths of a save under way, and the notices for them held until it
   * ends: its own if it saved, counted if it did not. */
  saving: Set<string> | null;
  held: [path: string, count: () => void][];
  /** Full read checks run, counted (for tests). */
  checks: number;
  /** Renewals that found it still good, counted (for tests). */
  renewals: number;
  /** Checks run alongside a full read check that ended, counted (for
   * tests). */
  alongside: number;
  /** Notices taken as a save's own, counted (for tests). */
  ownTaken: number;
  /** Aborted when the vouch is withdrawn (its watch stopped, its host
   * closing): a renewal under way is stopped. */
  ended: AbortController;
}
/** What a full read check found, and when it began. */
interface Verification {
  notices: number;
  at: number;
  digest: string;
  /** The folders the check read: each must be watched. */
  folders: ReadonlySet<string>;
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
  seen: FolderWord,
  /** Settles once the watch has noticed every change made before the call;
   * false when that cannot be told. Without it a read right after an edit
   * would be vouched for as it was before. */
  caughtUp: () => Promise<boolean>,
): () => void {
  const vouch: Vouch = {
    word,
    seen,
    caughtUp,
    verified: null,
    renewing: null,
    renewal: null,
    skipped: 0,
    checks: 0,
    renewals: 0,
    alongside: 0,
    ownTaken: 0,
    own: new Map(),
    ownFolder: null,
    saving: null,
    held: [],
    ended: new AbortController(),
  };
  vouches.set(root, vouch);
  return () => {
    vouch.ended.abort();
    if (vouches.get(root) === vouch) vouches.delete(root);
  };
}

/** Before a read asks `readVouch`: waits until the watch has noticed every
 * change made before the read (`vouchForReads`' `caughtUp`). Where it cannot
 * tell, nothing is vouched for until the next full check. */
export async function noticesSoFar(root: string): Promise<void> {
  const vouch = vouches.get(root);
  if (!vouch || (await vouch.caughtUp())) return;
  vouch.verified = vouch.renewing = null;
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
  if (!now.recursive)
    for (const path of read) if (!now.folders.has(path)) return null;
  const top = join(root, designFolder);
  for (const [path, identity] of now.folders)
    if (folderIdentity(path ? join(top, path) : top) !== identity) return null;
  return now.notices;
}

/** The folder digest the store holds with no write or load under way,
 * under this release's load rule; null otherwise (or with no store). */
export const heldDigest = (root: string) => ofStore(root, heldDigestOf);

/** Whether a save can compare its files with those the store holds: not
 * before the first save after the store was built from the folder. */
export const comparesItsFiles = (root: string) =>
  ofStore(root, (db) => {
    const held = db.prepare("SELECT value FROM meta WHERE key=?").get(tracked);
    return held?.value === trackedForm;
  }) ?? false;

/** What `read` finds in the store of `root`; null with none to read. */
function ofStore<T>(
  root: string,
  read: (db: ReturnType<typeof openDatabase>) => T,
): T | null {
  try {
    const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}
/** `heldDigest` of an open store. */
export function heldDigestOf(db: ReturnType<typeof openDatabase>) {
  const marks = new Map(
    db
      .prepare("SELECT key,value FROM meta WHERE key IN (?,?,?,?,?)")
      .all(written, dirty, loading, writing, heldRule)
      .map((r) => [String(r.key), String(r.value)]),
  );
  return marks.size === 2 && marks.get(heldRule) === loadRule
    ? (marks.get(written) ?? null)
    : null;
}

/** Now, on the clock vouches are aged by. */
export const vouchClock = () => clock();

/**
 * Whether a read of `root` is vouched for, with no check to wait for: the
 * watch still counts what a full check began with, every folder that check
 * read is watched as when the vouch was made, and the store holds the
 * digest it found. "fresh" within `vouchLifetimeMs` of that check's start;
 * "renew" past it but within twice it, also while the renewal that replaces
 * it runs: the read is answered, and the caller starts a renewal (one runs
 * at a time). Past twice it, "wait" while a renewal runs (the read waits
 * for it: `renewalEnded`), else null. Null otherwise: the read waits for a
 * full check.
 */
export function readVouch(root: string): "fresh" | "renew" | "wait" | null {
  const vouch = vouches.get(root);
  const verified = vouch?.verified ?? vouch?.renewing;
  if (!vouch || !verified) return null;
  const holds =
    watched(root, vouch.word, verified.folders) === verified.notices &&
    heldDigest(root) === verified.digest;
  if (!holds) return null;
  const age = clock() - verified.at;
  if (age >= 2 * vouchLifetimeMs) return vouch.renewal ? "wait" : null;
  vouch.skipped++;
  return vouch.verified && age < vouchLifetimeMs ? "fresh" : "renew";
}

/**
 * Renews the vouch for reads of `root` past its lifetime, unless a renewal
 * runs: `check` (read-only, off the main thread: design-renew.ts) says
 * whether the folder holds exactly the store's manifest, and the folders it
 * read. Reads the old vouch holds for exactly are answered meanwhile. It is
 * renewed, from the renewal's start, only when the folder matched, the
 * watch vouched the same count throughout with every folder the check read
 * watched, and the store holds the same digest at the end; otherwise it is
 * withdrawn, and the next read checks in full (and loads what changed).
 * `check` is stopped by the signal it is given when the vouch is withdrawn.
 */
export function renewVouchWith(
  root: string,
  check: (signal: AbortSignal) => Promise<{
    matched: boolean;
    folders: readonly string[];
    /** The held digest the folder was compared with (null: none, or it
     * changed while the check ran). */
    digest: string | null;
  }>,
): void {
  const vouch = vouches.get(root);
  const previous = vouch?.verified;
  if (!vouch || vouch.renewal || !previous) return;
  const notices = watched(root, vouch.word, previous.folders);
  if (notices !== previous.notices) return;
  vouch.checks++;
  vouch.renewing = previous;
  vouch.verified = null;
  const at = clock();
  let ended!: () => void;
  // Set before the check starts, so one that fails as it starts still ends
  // it (below): a renewal never outlives its own end.
  const renewal = new Promise<void>((resolve) => (ended = resolve));
  vouch.renewal = renewal;
  const run = async () => {
    let renewed: Verification | null = null;
    try {
      const found = await check(vouch.ended.signal);
      const folders = new Set(found.folders);
      if (
        found.matched &&
        found.digest === previous.digest &&
        folders.size > 0 &&
        vouches.get(root) === vouch &&
        watched(root, vouch.word, folders) === notices &&
        heldDigest(root) === previous.digest
      )
        renewed = { notices, at, digest: previous.digest, folders };
    } catch {
      // Withdrawn (below): the next read checks in full.
    } finally {
      vouch.renewing = null;
      if (vouch.renewal === renewal) vouch.renewal = null;
      if (renewed) vouch.renewals++;
      // A full check that ended meanwhile keeps the vouch it made.
      if (renewed && !vouch.verified) vouch.verified = renewed;
      ended();
    }
  };
  void run();
}

/** The end of the renewal under way for `root`, if any. */
export async function renewalEnded(root: string): Promise<void> {
  await vouches.get(root)?.renewal;
}

/** How many reads of `root` its vouch has spared a check (for tests). */
export const vouchedReads = (root: string) => vouches.get(root)?.skipped ?? 0;

/** How many renewals found the vouch for reads of `root` still good (for
 * tests). */
export const vouchRenewals = (root: string) => vouches.get(root)?.renewals ?? 0;

/** How many checks ran alongside a full read check of `root` (for
 * tests). */
export const vouchChecksAlongside = (root: string) =>
  vouches.get(root)?.alongside ?? 0;

/** How many full read checks of `root` ran under its vouch (for tests). */
export const vouchedChecks = (root: string) => vouches.get(root)?.checks ?? 0;

/** How many of the watch's notices for `root` were taken as a save's own
 * (for tests). */
export const ownNoticesTaken = (root: string) =>
  vouches.get(root)?.ownTaken ?? 0;

/** A full read check's outcome, and whether the watch vouched for the
 * whole time it ran. */
export interface Verified<T> {
  outcome: PromiseSettledResult<T>;
  watchedThroughout: boolean;
}

/** What a full check running elsewhere (Studio's start-up load) read of
 * the folder it is loading: its digest (`stateDigest`) and the digest of
 * its files' paths and stat keys (`stateStats`). */
export interface FolderRead {
  digest: string;
  stats: string;
}

/** Runs a full read check of `root`: whether it ends well or not, says
 * whether the watch vouched the same count from its start to its end with
 * every folder the check read watched; when it ends well so, and the store
 * holds the digest it checked, records that for later reads, dated from
 * its start, or from the start of the newest check alongside it that found
 * the folder it `read` (`checkAlongside`). */
export async function verifying<T>(
  root: string,
  check: () => Promise<T>,
  /** The folders a check run elsewhere read, from its outcome (one run in
   * this process records its own as it reads them). */
  walked?: (value: T) => Iterable<string>,
  /** What the check read of the folder, once it has (`checkAlongside`). */
  read?: Promise<FolderRead>,
): Promise<Verified<T>> {
  const vouch = vouches.get(root);
  if (!vouch)
    return { outcome: await settled(check()), watchedThroughout: false };
  vouch.checks++;
  vouch.own.clear();
  const notices = watched(root, vouch.word, new Set()),
    at = clock(),
    folders = new Set<string>();
  vouch.verified = null;
  const newest = read && checkAlongside(root, vouch, read);
  const outcome = await settled(walkedFolders.run(folders, check));
  const later = newest?.();
  if (walked && outcome.status === "fulfilled")
    for (const folder of walked(outcome.value)) folders.add(folder);
  const watchedThroughout =
    notices !== null &&
    folders.size > 0 &&
    watched(root, vouch.word, folders) === notices &&
    vouches.get(root) === vouch;
  if (watchedThroughout && outcome.status === "fulfilled") {
    const digest = heldDigest(root);
    if (digest !== null)
      vouch.verified =
        later &&
        later.digest === digest &&
        watched(root, vouch.word, later.folders) === later.notices
          ? later
          : { notices, at, digest, folders };
  }
  return { outcome, watchedThroughout };
}

/**
 * Checks `root`'s folder while a long full read check runs (Studio's
 * start-up load at 100k records takes many times the vouch's lifetime),
 * so that the vouch it leaves is dated from a recent check rather than its
 * own start, and the read after it need not check in full again. Once the
 * long check has told what it `read`, every file's path and stat key is
 * compared with that (`folderStats`): the same, the folder is the one it
 * read, as a manifest's stat keys tell a read. The first check begins half
 * a lifetime after now, each later one half a lifetime after the one
 * before ended: the newest is then within its lifetime at the load's end,
 * and no renewal (design-renew.ts) starts while the load's process ends.
 * Each runs on this thread, holding one directory entry at a time, so it
 * adds nothing to this process's memory while the load's own peaks, and
 * lets other work run as it goes (`folderStats`): its mark, the watch's
 * count and the clock, is taken before it starts, and a change it meets
 * after that is a mismatch. A walk under way when the checks stop ends.
 * Returns the function that stops the checks and gives the newest that
 * found the folder read.
 */
function checkAlongside(
  root: string,
  vouch: Vouch,
  read: Promise<FolderRead>,
): () => Verification | null {
  let newest: Verification | null = null,
    stopped = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  const begun = performance.now();
  const run = async (folder: FolderRead) => {
    if (stopped) return;
    const notices = watched(root, vouch.word, new Set()),
      at = clock(),
      folders = new Set<string>();
    if (notices !== null) {
      try {
        const stats = await walkedFolders.run(folders, () =>
          folderStats(root, () => stopped),
        );
        if (!stopped && stats === folder.stats && folders.size)
          newest = { notices, at, digest: folder.digest, folders };
      } catch {
        // None from this one: a folder a walk in order decides on.
      }
      vouch.alongside++;
    }
    if (stopped) return;
    timer = setTimeout(() => void run(folder), vouchLifetimeMs / 2);
    timer.unref();
  };
  void read.then((folder) => {
    if (stopped) return;
    const delay = vouchLifetimeMs / 2 - (performance.now() - begun);
    timer = setTimeout(() => void run(folder), Math.max(0, delay));
    timer.unref();
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
    return newest;
  };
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
  /** The watch counted: a count is that watch's alone. */
  watch: object;
}
export function watchMark(root: string): WatchMark | null {
  const vouch = vouches.get(root);
  if (!vouch) return null;
  const notices = watched(root, vouch.seen, new Set());
  return notices === null ? null : { notices, at: clock(), watch: vouch };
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
    // Another watch of the folder since (a second Studio in this process)
    // counts from zero: its count says nothing of this one's.
    vouch === mark.watch &&
    mark.folders.size > 0 &&
    clock() - mark.at < vouchLifetimeMs &&
    watched(root, vouch.seen, mark.folders) === mark.notices
  );
}

/** The most files registered as a save's own at once: a larger save's
 * notices are counted, and older entries go to make room. Entries are also
 * dropped at every full check, so with notices coalesced or never coming
 * the registry stays within this. */
const ownLimit = 1000;

/**
 * Whether the watch's notice for `path` (in the design folder) is taken
 * care of here: true for a notice that is a held save's own (the file holds
 * what the save wrote, or is still gone), or that is held until a save
 * under way ends (then counted by `count` unless it is the save's own), or
 * that names a writer's staging file (never a design file; the rename that
 * follows is noticed). False otherwise: the caller counts it.
 *
 * A file that holds exactly what the save wrote holds what the store holds,
 * so its notice changes nothing a read would load, even when another writer
 * wrote the same bytes.
 */
export function ownNotice(
  root: string,
  path: string,
  count: () => void,
): boolean {
  if (stagingFile(root, path)) return true;
  const vouch = vouches.get(root);
  if (!vouch) return false;
  if (vouch.saving?.has(path)) {
    vouch.held.push([path, count]);
    return true;
  }
  if (!vouch.own.has(path)) return false;
  // Another writer since (the CLI, say) left the store holding another
  // folder: this save's files say nothing of it, so none is its own now.
  if (heldDigest(root) !== vouch.ownFolder) {
    vouch.own.clear();
    return false;
  }
  if (holdsWritten(root, path, vouch.own.get(path)!)) {
    vouch.ownTaken++;
    return true;
  }
  vouch.own.delete(path);
  return false;
}

/** Whether `path` names a writer's staging file, as a design write makes
 * it (a regular file, or already renamed into place): never a design file,
 * and the rename that follows is noticed. A directory of that name is not
 * one, so its notice counts. */
function stagingFile(root: string, path: string) {
  if (!designStagingName.test(basename(path))) return false;
  try {
    return lstatSync(join(root, designFolder, path)).isFile();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Whether the design file `path` holds `digest` (null: is absent). */
function holdsWritten(root: string, path: string, digest: string | null) {
  try {
    const text = readDesignFile(join(root, designFolder, path));
    return digest !== null && fileDigest(text) === digest;
  } catch (error) {
    return (
      digest === null && (error as NodeJS.ErrnoException).code === "ENOENT"
    );
  }
}

/**
 * Starts a held save's writes of `writes` (path → digest written, or null
 * when removed) under the design lock; null when no watch vouches for
 * `root` or the save is too large to register. The function returned ends
 * it, still under the lock: with `saved` (the folder digests the store held
 * before and holds now), right after the store records the new one, its
 * files are registered as its own and a vouch for the folder it started
 * from is carried to the folder it left, its check's start kept (so a lost
 * notice is still found within `vouchLifetimeMs` of that check); without,
 * nothing is registered and the notices held meanwhile are counted.
 */
export function savingOwnFiles(
  root: string,
  writes: ReadonlyMap<string, string | null>,
): ((saved: { from: string; to: string } | null) => void) | null {
  const vouch = vouches.get(root);
  if (writes.size > ownLimit) return null;
  // A thread with no watch of its own saves for one that watches (the MCP
  // server's links worker): that thread's vouch registers them.
  if (!vouch) return ownRelay?.(root, writes) ?? null;
  if (vouch.saving) return null;
  vouch.saving = new Set(writes.keys());
  for (const path of writes.keys()) vouch.own.delete(path);
  return (saved) => {
    vouch.saving = null;
    const held = vouch.held;
    vouch.held = [];
    // A vouch withdrawn meanwhile (Studio closing) registers nothing.
    if (vouches.get(root) !== vouch) saved = null;
    if (saved) {
      // Bounded: past `ownLimit` entries the older ones go (their notices,
      // should any still come, are counted).
      if (vouch.own.size + writes.size > ownLimit) vouch.own.clear();
      for (const [path, digest] of writes) vouch.own.set(path, digest);
      vouch.ownFolder = saved.to;
      carry(root, vouch, writes, saved.from, saved.to);
    }
    for (const [path, count] of held)
      if (!saved || !ownNotice(root, path, count)) count();
  };
}

/** Where this thread's saves register their own files when it holds no
 * vouch of its own: a worker whose server watches the folder sets it
 * (`relayOwnFiles`), and it answers as `savingOwnFiles` does there. */
let ownRelay: typeof savingOwnFiles | null = null;
export function relayOwnFiles(relay: typeof savingOwnFiles | null): void {
  ownRelay = relay;
}

/** A vouch for the folder digest `from` made one for `to`: the folder a
 * check found and the watch saw unchanged since, changed only by this
 * save's own files, each in a folder the vouch watches. */
function carry(
  root: string,
  vouch: Vouch,
  writes: ReadonlyMap<string, string | null>,
  from: string,
  to: string,
) {
  const verified = vouch.verified;
  if (
    !verified ||
    verified.digest !== from ||
    watched(root, vouch.word, verified.folders) !== verified.notices
  )
    return;
  for (const path of writes.keys()) {
    const folder = path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : "";
    if (!verified.folders.has(folder)) return;
  }
  vouch.verified = { ...verified, digest: to };
}
