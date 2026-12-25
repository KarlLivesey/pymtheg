// SPDX-License-Identifier: MIT
/** Brings a change made to the design files outside Studio (an editor, a
 * checkout, the CLI or MCP) to open Studio screens. The folder is watched
 * as auto-sync watches a project (`watchProject`); a notice loads it as a
 * read would (`loadDesignTextForRead`), with the planning watch held, as
 * for Studio's own writes, so the store change the load makes is announced
 * by the planning refresh. A folder the load refuses (a file that does not
 * parse, say) changes no store: the screens are told anyway (`announce`,
 * "refused"), and their own checked reads report why; a load that succeeds
 * and changes no store is announced too ("loaded"), so an undone edit clears
 * the error of a screen that read before it was undone, also when no load
 * here saw the edit. Notices during a load ask for one more
 * load after it, so a burst of edits costs at most two loads. A load
 * waiting for the design lock (another process writing) is abandoned when
 * Studio closes. Where the folder cannot be watched, reads still load it
 * before answering. The MCP server watches it the same way, with no
 * screens to tell (no planning watch, nothing announced): its reads take
 * the watch's word as Studio's do (`designWord`, design-vouch.ts). */
import { lstatSync, watch as watchFolder, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { folderIdentity } from "../shared/file-stat.js";
import {
  containedChanges,
  loadDesignTextUnlessFull,
} from "../architecture/design-sync.js";
import {
  DesignLoadStopped,
  forkDesignLoad,
  runDesignLoad,
} from "./design-load-process.js";
import {
  caughtUp,
  closeWatch,
  streamRebuilt,
  watchProject,
  type ProjectWatch,
} from "../graph/watch.js";
import { designFolder, layout } from "../storage/layout.js";
import { untilAborted } from "../architecture/design-lock.js";
import { ownNotice } from "../architecture/design-vouch.js";
import { holdPlanningForLoad, type PlanningWatch } from "./planning-watch.js";

/** What a watch load found, as announced. */
export type DesignOutcome = "loaded" | "refused";

export interface DesignWatch {
  root: string;
  /** Held during a load, so the store change it makes is announced; none
   * where no screen is told (the MCP server). */
  planning: PlanningWatch | null;
  /** Tells open screens of a load's outcome (a planning event). */
  announce: (outcome: DesignOutcome) => Promise<void>;
  /** The last load's outcome; null before the first. */
  outcome: DesignOutcome | null;
  /** Stops a load's wait for the design lock when Studio closes. */
  abort: AbortController;
  /** The folder's watch; none while the folder is missing or unwatchable. */
  watch: ProjectWatch | null;
  /** The watch of the folder's parent, for the folder made, removed or
   * replaced (moved aside and made again): the folder's own watch follows
   * the folder it was set on, wherever it goes. None without the parent. */
  parent: FSWatcher | null;
  /** Why the folder is not watched (missing, or the watch refused or
   * ended), while `watch` is null. */
  unavailable: string | null;
  /** Notices received, counted; and how many of them the last finished
   * load covers. Equal while watched: every edit noticed is loaded. */
  noticed: number;
  handled: number;
  /** Starting a watch: one at a time. */
  starting: Promise<void> | null;
  /** The load under way, if any. */
  loading: Promise<void> | null;
  /** Loads run, counted (for tests). */
  loads: number;
  /** The paths noticed since the last load began, kept to one past what a
   * contained edit takes (`containedChanges`); and whether a notice named
   * no path (the folder made or replaced, a catch-up), which says nothing
   * of how much changed. */
  paths: Set<string>;
  unnamed: boolean;
  closed: boolean;
}

/** Watches the design folder of `root`, when it can; resolves once the
 * watch holds, so an edit made after it is noticed. */
export async function watchDesign(
  root: string,
  planning: PlanningWatch | null = null,
  announce: (outcome: DesignOutcome) => Promise<void> = async () => {},
): Promise<DesignWatch> {
  const design = designWatch(root, planning, announce);
  await armDesignWatch(design);
  return design;
}

/** A design watch not watching yet (`armDesignWatch`): a caller that
 * keeps it before arming it can stop it at any time, a start under way
 * included (`stopDesignWatch`). */
export function designWatch(
  root: string,
  planning: PlanningWatch | null = null,
  announce: (outcome: DesignOutcome) => Promise<void> = async () => {},
): DesignWatch {
  return {
    root,
    planning,
    announce,
    outcome: null,
    abort: new AbortController(),
    watch: null,
    parent: null,
    unavailable: null,
    noticed: 0,
    handled: 0,
    starting: null,
    loading: null,
    loads: 0,
    paths: new Set(),
    unnamed: false,
    closed: false,
  };
}

/** Starts `design`'s watch of the folder and of its parent; resolves once
 * they hold, or at once when it was stopped meanwhile. */
export async function armDesignWatch(design: DesignWatch): Promise<void> {
  await startDesignWatch(design, false);
  if (design.closed) return;
  const top = join(design.root, designFolder);
  try {
    // Only a real folder is watched: a link could point anywhere.
    const parent = lstatSync(dirname(top));
    if (parent.isSymbolicLink() || !parent.isDirectory()) return;
    design.parent = watchFolder(dirname(top), (_event, name) => {
      // The folder itself made, removed or replaced: watched afresh, its
      // identity aside (a folder made again can get the inode of the one
      // removed just before it).
      if (name === null || name === basename(top)) void rearm(design, true);
    });
    design.parent.on("error", () => {
      design.parent?.close();
      design.parent = null;
      streamRebuilt();
    });
    streamRebuilt();
    // A folder replaced after its watch was set and before the parent's
    // was is caught here.
    void rearm(design);
  } catch {
    // No parent yet: the first design write makes it, and starts the watch
    // from the planning change it makes.
  }
}

const linkAt = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Watches the design folder now at its path when it is not the one
 * watched: a folder made, or one that replaced it, is watched afresh and
 * loaded once (an edit made before the watch held is not missed); a
 * removed one is no longer watched. */
async function rearm(design: DesignWatch, always = false): Promise<void> {
  if (design.closed) return;
  await design.starting;
  const top = join(design.root, designFolder);
  const now = folderIdentity(top);
  const watched = design.watch?.identities.get("");
  if (!always && design.watch && watched !== undefined && watched === now)
    return;
  // The old watch's word no longer holds (its folder's identity is not the
  // path's), so nothing it vouched for stands; the new watch counts a
  // notice when it starts, so no mark taken before matches it either.
  if (design.watch) closeWatch(design.watch);
  design.watch = null;
  if (now === null) {
    // Gone, or something other than a real folder (a link the scan
    // refuses): not watched until a real folder is there again.
    design.unavailable = linkAt(top)
      ? "the design folder is a symbolic link"
      : "the design folder is missing";
    return;
  }
  await startDesignWatch(design);
}

/** Starts the watch if the folder is there and nothing watches it yet. A
 * folder made after Studio started (the first design write) is watched
 * from the planning change that write makes, and loaded once then: an
 * edit made before its watch held is not missed. */
export function startDesignWatch(
  design: DesignWatch,
  catchUp = true,
): Promise<void> {
  if (design.closed || design.watch) return Promise.resolve();
  return (design.starting ??= (async () => {
    const top = join(design.root, designFolder);
    // Only real folders: a link could point anywhere.
    if (linkAt(dirname(top)) || linkAt(top)) {
      design.unavailable = "the design folder is a symbolic link";
      return;
    }
    const own: { watch?: ProjectWatch } = {};
    // Every folder the design scan reads is watched (design-folder.ts).
    const watch = await watchProject(
      join(design.root, designFolder),
      undefined,
      // A notice of this process's own save is not a change (design-vouch.ts).
      (path) => {
        if (!ownNotice(design.root, path, () => noticed(design, path)))
          noticed(design, path);
      },
      // A late failure of a watch already replaced is not this one's.
      (reason) => {
        if (own.watch && design.watch !== own.watch) return;
        design.watch = null;
        design.unavailable = reason;
      },
      // One watch of the whole tree is set above it: its marks are not
      // written among the design files.
      {
        everything: true,
        top: dirname(top),
        markAt: join(design.root, layout.watchMark),
      },
    );
    if ("unavailable" in watch) {
      design.unavailable = watch.unavailable;
      return;
    }
    own.watch = watch;
    // The folder the watch was set on is the real folder at the path now:
    // a link or another folder put there while the watch was being set is
    // not watched (checked by identity once the watch holds, the most a
    // watch set by path allows).
    const held = watch.identities.get("");
    if (held === undefined || held !== folderIdentity(top)) {
      closeWatch(watch);
      design.unavailable = linkAt(top)
        ? "the design folder is a symbolic link"
        : "the design folder changed while its watch was set";
      if (held !== undefined && folderIdentity(top) !== null)
        setImmediate(() => void rearm(design));
      return;
    }
    design.unavailable = null;
    if (design.closed) closeWatch(watch);
    else {
      design.watch = watch;
      if (catchUp) noticed(design);
    }
  })().finally(() => {
    design.starting = null;
  }));
}

function noticed(design: DesignWatch, path?: string): void {
  if (design.closed) return;
  design.noticed++;
  if (path === undefined) design.unnamed = true;
  else if (design.paths.size <= containedChanges) design.paths.add(path);
  // A load under way loads once more after it for the notices it did not
  // count (`upTo`).
  if (design.loading) return;
  design.loading = (async () => {
    let upTo: number;
    do {
      // The notices of what is written already (an edit of many files
      // arrives as many) are counted first.
      await designCaughtUp(design);
      upTo = design.noticed;
      if (design.closed) break;
      // More files changed than a contained edit takes, each named: only a
      // reconcile of the whole folder can load them, so no check is made
      // here first. Anything less certain is checked here as before.
      const whole = !design.unnamed && design.paths.size > containedChanges;
      design.paths = new Set();
      design.unnamed = false;
      // A load that did not end leaves its notices unhandled: the watch
      // gives no word, and reads check the folder themselves.
      design.loads++;
      if (await load(design, whole)) design.handled = upTo;
    } while (design.noticed > upTo && !design.closed);
  })().finally(() => {
    design.loading = null;
  });
}

/** Loads the folder; whether the load ended (with the folder loaded or
 * refused). A reconcile of the whole folder runs in a process of its own
 * (design-load-process.ts), as Studio's start-up load does: this process
 * keeps answering meanwhile, and gets back none of the memory such a load
 * takes. Its lock waits count as this process's; Studio closing stops it. */
async function load(design: DesignWatch, whole: boolean): Promise<boolean> {
  const settle = design.planning
    ? holdPlanningForLoad(design.planning)
    : () => Promise.resolve();
  const stored = design.planning?.seen;
  let outcome: DesignOutcome = "loaded",
    ended = true;
  try {
    // As a read loads it (keeping no stat keys), its lock wait stoppable.
    const here = whole
      ? "full"
      : await loadDesignTextUnlessFull(design.root, design.abort.signal);
    if (here === "full")
      await runDesignLoad(forkDesignLoad(), design.root, design.abort.signal);
  } catch (error) {
    // A child that stopped with no answer says nothing of the folder.
    if (error instanceof DesignLoadStopped) ended = false;
    else outcome = "refused";
  } finally {
    // Announces the store change the load made, if any; once Studio is
    // closing, nothing is announced and close does not wait for it.
    const settled = settle();
    if (!design.closed) await untilClosed(design, settled);
  }
  if (design.closed || !ended) return ended;
  const before = design.outcome;
  design.outcome = outcome;
  // The store change was announced as the hold on the planning watch ended.
  const told = design.planning?.seen !== stored;
  if (outcome === "refused" || before === "refused" || !told)
    await untilClosed(design, design.announce(outcome));
  return true;
}
/** An announcement's end, or Studio's closing: what announces reads the
 * design, and may wait for its lock as long as another process holds it. */
const untilClosed = (design: DesignWatch, announced: Promise<void>) =>
  untilAborted(announced, design.abort.signal).catch(() => {});

/** Settles once every change made to the folder before the call has been
 * noticed; false when that cannot be told. */
export const designCaughtUp = (design: DesignWatch): Promise<boolean> =>
  design.watch
    ? caughtUp(design.watch)
    : new Promise((resolve) => setImmediate(() => resolve(false)));

/** Stops watching; resolves once a load under way has ended (one waiting
 * for the design lock stops waiting). */
export async function stopDesignWatch(design: DesignWatch): Promise<void> {
  design.closed = true;
  design.abort.abort();
  if (design.watch) closeWatch(design.watch);
  design.watch = null;
  design.parent?.close();
  design.parent = null;
  streamRebuilt();
  design.unavailable = "Studio closed";
  await design.starting;
  await design.loading;
}

/** The design watch's word for reads (design-vouch.ts): its count of
 * notices and its folders' identities while it watches, is starting or
 * loading nothing, has handled every notice and its last load was not
 * refused; else null. */
export const designWord = (design: DesignWatch) =>
  !design.loading &&
  design.noticed === design.handled &&
  design.outcome !== "refused"
    ? designSeen(design)
    : null;

/** The design watch's notices and folders while it watches, a load of its
 * own under way or not (design-vouch.ts `unchangedSince`); null while a
 * walk sets its watches (a folder below one watched may not be watched
 * yet). Its count is of notices and of walks ended, so a check that a walk
 * ended during never vouches. */
export const designSeen = (design: DesignWatch) =>
  !design.closed &&
  design.watch &&
  !design.watch.closed &&
  !design.starting &&
  !design.watch.relooking &&
  design.watch.walking === 0
    ? {
        notices: design.noticed + design.watch.walksEnded,
        folders: design.watch.identities,
        recursive: design.watch.recursive,
      }
    : null;
