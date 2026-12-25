// SPDX-License-Identifier: MIT
/**
 * Auto-sync for a project with nothing to index: no file any language module
 * claims or reads as context (a design alone), and no graph store holding
 * indexed files (a store that does is brought up to date by a first sync, as
 * at any start). No daemon, sync process or language module is started for
 * it; the tree is watched instead, and the first file a module would read
 * starts auto-sync as any project starts it. Until then a graph read answers
 * from an empty tree (`emptySnapshot`).
 *
 * Every change is looked at by one loop, in turn: a change to what the walk
 * takes (an ignore file, the settings) watches and walks the tree again
 * under the new rules; any other path is read as a capture reads it (a
 * folder moved in is walked). A change noticed while the loop looks is
 * looked at next, so none is lost.
 */
import { projectSourceFilter } from "../graph/commands-settings.js";
import {
  changesWalkRules,
  type InventorySnapshot,
} from "../graph/live-inventory.js";
import { discoverClaims, type LanguageClaims } from "../graph/registry.js";
import type { SourceFilter } from "../graph/source-filter.js";
import {
  hasSourceFiles,
  hasSourceFilesAt,
  storeHoldsFiles,
} from "../graph/source-presence.js";
import {
  caughtUp,
  closeWatch,
  watchProject,
  type ProjectWatch,
} from "../graph/watch.js";

/** A project's auto-sync waiting for something to index. Plain state. */
export interface WaitingSync<S> {
  readonly root: string;
  readonly claims: readonly LanguageClaims[];
  /** Starts auto-sync as a project with something to index starts it. */
  readonly start: () => Promise<S | undefined>;
  watch: ProjectWatch | undefined;
  /** The rules the watch and the last walk followed. */
  filter: SourceFilter | undefined;
  /** Paths noticed and not yet looked at. */
  readonly noticed: Set<string>;
  /** The loop looking at them, while it runs. */
  looking: Promise<void> | undefined;
  /** Notices taken, for the empty tree's snapshots (`emptySnapshot`). */
  notices: number;
  /** The one start of auto-sync, once begun; the stop path awaits it. */
  started: Promise<S | undefined> | undefined;
  /** Auto-sync, once that start has ended (undefined if it failed). */
  sync: S | undefined;
  startEnded: boolean;
  closed: boolean;
}

/** Waits at `root` when it has nothing to index; undefined when it has (or
 * its tree cannot be watched): the caller then starts auto-sync now. */
export async function waitForSource<S>(
  root: string,
  graphStore: string,
  start: () => Promise<S | undefined>,
): Promise<WaitingSync<S> | undefined> {
  if (storeHoldsFiles(graphStore)) return undefined;
  const state: WaitingSync<S> = {
    root,
    claims: await discoverClaims(),
    start,
    watch: undefined,
    filter: undefined,
    noticed: new Set(),
    looking: undefined,
    notices: 0,
    started: undefined,
    sync: undefined,
    startEnded: false,
    closed: false,
  };
  // Looked at by hand, before any notice can start auto-sync: either the
  // caller starts it, or the state waits and owns every start from here.
  const found = await watchAndWalk(state);
  // The watch failed while it was set up: the start is under way, and ours.
  if (state.started) return state;
  if (found) {
    state.closed = true;
    if (state.watch) closeWatch(state.watch);
    return undefined;
  }
  if (state.noticed.size) lookAgain(state);
  return state;
}

/** Settles once every file made before the call has been noticed and looked
 * at; where that cannot be told auto-sync starts, as where the tree cannot be
 * watched. */
export async function waitingCaughtUp<S>(state: WaitingSync<S>): Promise<void> {
  if (state.watch && !(await caughtUp(state.watch))) begin(state);
  await state.looking;
}

/** The tree a waiting project's reads take: nothing to index. */
export function emptySnapshot<S>(state: WaitingSync<S>): InventorySnapshot {
  return {
    files: [],
    unclaimed: [],
    ignoredSymlinks: [],
    notices: state.notices,
  };
}

/** Watches the tree under its current rules, then walks it: a file written
 * before the watch was set is found by the walk, one after by the watch.
 * True when there is something to index or the tree cannot be watched. */
async function watchAndWalk<S>(state: WaitingSync<S>): Promise<boolean> {
  const filter = await projectSourceFilter(state.root);
  if (state.closed || state.started) return false;
  const watch = await watchProject(
    state.root,
    filter,
    (path) => noticed(state, path),
    () => begin(state),
  );
  if ("unavailable" in watch) return true;
  // Closed, or started (the old watch failed, say), while it was set up.
  if (state.closed || state.started) {
    closeWatch(watch);
    return false;
  }
  if (state.watch) closeWatch(state.watch);
  state.watch = watch;
  state.filter = filter;
  return hasSourceFiles(state.root, state.claims, filter);
}

function noticed<S>(state: WaitingSync<S>, path: string): void {
  if (state.closed || state.started) return;
  state.notices++;
  state.noticed.add(path);
  // Before `waitForSource` returns, its own look takes these up.
  if (state.filter) lookAgain(state);
}

function lookAgain<S>(state: WaitingSync<S>): void {
  state.looking ??= look(state).finally(() => {
    state.looking = undefined;
    if (state.noticed.size && !state.closed && !state.started) lookAgain(state);
  });
}

async function look<S>(state: WaitingSync<S>): Promise<void> {
  while (state.noticed.size && !state.closed && !state.started) {
    const paths = [...state.noticed];
    state.noticed.clear();
    let found: boolean;
    try {
      found = paths.some(changesWalkRules)
        ? await watchAndWalk(state)
        : await anyHasSource(state, paths);
    } catch {
      found = true; // Not readable here: auto-sync reads it as it can.
    }
    if (state.closed) return;
    if (found) return begin(state);
  }
}

async function anyHasSource<S>(
  state: WaitingSync<S>,
  paths: readonly string[],
): Promise<boolean> {
  for (const path of paths) {
    if (state.closed) return false;
    if (await hasSourceFilesAt(state.root, state.claims, state.filter!, path))
      return true;
  }
  return false;
}

/** Starts auto-sync, once: the watch ends and the start is the stop path's. */
function begin<S>(state: WaitingSync<S>): void {
  if (state.closed || state.started) return;
  if (state.watch) closeWatch(state.watch);
  state.watch = undefined;
  state.started = state.start().then(
    (sync) => {
      state.startEnded = true;
      return (state.sync = sync);
    },
    () => {
      state.startEnded = true;
      return undefined;
    },
  );
}

/** Ends the wait; returns auto-sync if it had started, for the caller to stop. */
export async function stopWaiting<S>(
  state: WaitingSync<S>,
): Promise<S | undefined> {
  state.closed = true;
  if (state.watch) closeWatch(state.watch);
  state.watch = undefined;
  await state.looking;
  return state.started;
}
