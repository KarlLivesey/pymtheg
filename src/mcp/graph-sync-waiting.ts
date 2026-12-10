// SPDX-License-Identifier: MIT
/**
 * Auto-sync for a project with nothing to index: no file any language module
 * claims or reads as context (a design alone). No daemon, sync process or
 * language module is started for it; the tree is watched instead, and the
 * first file a module would read, or a change to what the walk takes,
 * starts auto-sync as any project starts it. Until then the graph is as
 * it stands (none: code-graph reads answer that no code is indexed).
 */
import { projectSourceFilter } from "../graph/commands-settings.js";
import { changesWalkRules } from "../graph/live-inventory.js";
import { discoverClaims, type LanguageClaims } from "../graph/registry.js";
import { hasSourceFiles, wantedPath } from "../graph/source-presence.js";
import { closeWatch, watchProject, type ProjectWatch } from "../graph/watch.js";

/** A project's auto-sync waiting for something to index. Plain state. */
export interface WaitingSync<S> {
  readonly root: string;
  readonly claims: readonly LanguageClaims[];
  /** Starts auto-sync as a project with something to index starts it. */
  readonly start: () => Promise<S | undefined>;
  watch: ProjectWatch | undefined;
  /** Auto-sync, once started. */
  sync: S | undefined;
  /** Its start, or a fresh look at the tree, while under way. */
  starting: Promise<void> | undefined;
  closed: boolean;
}

/** Waits at `root` when it has nothing to index; undefined when it has (or
 * its tree cannot be watched): the caller then starts auto-sync now. */
export async function waitForSource<S>(
  root: string,
  start: () => Promise<S | undefined>,
): Promise<WaitingSync<S> | undefined> {
  const claims = await discoverClaims();
  const state: WaitingSync<S> = {
    root,
    claims,
    start,
    watch: undefined,
    sync: undefined,
    starting: undefined,
    closed: false,
  };
  return (await watchUntilSource(state)) ? state : undefined;
}

/** Watches the tree under its rules now, then looks: a file written before
 * the watch was set is found by the look, one after by the watch. True when
 * watching with nothing found. */
async function watchUntilSource<S>(state: WaitingSync<S>): Promise<boolean> {
  const filter = await projectSourceFilter(state.root);
  const watch = await watchProject(
    state.root,
    filter,
    (path) => noticed(state, path),
    () => begin(state),
  );
  if ("unavailable" in watch) return false;
  if (
    state.closed ||
    (await hasSourceFiles(state.root, state.claims, filter))
  ) {
    closeWatch(watch);
    return false;
  }
  state.watch = watch;
  return true;
}

function noticed<S>(state: WaitingSync<S>, path: string): void {
  if (state.closed || state.sync || state.starting) return;
  if (wantedPath(state.claims, path)) begin(state);
  // The rules of what is walked changed (an ignore file, the settings): the
  // tree is looked at, and watched, again under them.
  else if (changesWalkRules(path)) {
    if (state.watch) closeWatch(state.watch);
    state.watch = undefined;
    state.starting = (async () => {
      try {
        if (!(await watchUntilSource(state))) await startNow(state);
      } finally {
        state.starting = undefined;
      }
    })();
  }
}

/** Starts auto-sync once. */
function begin<S>(state: WaitingSync<S>): void {
  if (state.closed || state.sync || state.starting) return;
  if (state.watch) closeWatch(state.watch);
  state.watch = undefined;
  state.starting = startNow(state).finally(() => {
    state.starting = undefined;
  });
}

async function startNow<S>(state: WaitingSync<S>): Promise<void> {
  if (state.closed) return;
  try {
    state.sync = await state.start();
  } catch {
    // As a start that fails at once: the graph stays as it was left.
  }
}

/** Starts auto-sync now, when a read needs the graph (a graph or link
 * query), and returns it once started; undefined when it did not start. */
export async function startedSync<S>(
  state: WaitingSync<S>,
): Promise<S | undefined> {
  while (state.starting) await state.starting;
  begin(state);
  await state.starting;
  return state.sync;
}

/** Ends the wait; returns auto-sync if it had started, for the caller to stop. */
export async function stopWaiting<S>(
  state: WaitingSync<S>,
): Promise<S | undefined> {
  state.closed = true;
  if (state.watch) closeWatch(state.watch);
  state.watch = undefined;
  await state.starting;
  return state.sync;
}
