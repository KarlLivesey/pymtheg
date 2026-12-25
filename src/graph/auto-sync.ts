// SPDX-License-Identifier: MIT
/**
 * Auto-sync: a long-lived process (an MCP server, Studio) keeps the
 * project's index current as files change, so a query never walks the tree.
 *
 * - Every such process watches the tree (watch.ts) and keeps a live
 *   inventory (live-inventory.ts), so its queries never walk the tree.
 * - The process holding the project's sync lease (sync-lease.ts) also
 *   syncs: once a burst of changes has settled, it runs one index of the
 *   noticed files through the host's `runSync`, the ordinary incremental
 *   index. The others read; the lease file carries the holder's state, so
 *   their answers say whether a sync is pending, and they take the lease
 *   over when the holder is gone.
 * - Where the tree cannot be watched (a network or FUSE filesystem, the
 *   system's watch limit), the mode is `on-demand` with the reason: queries
 *   sync as before. Auto-sync never goes silently stale.
 *
 * Reads never wait for a sync: an answer is the store as it stands, with
 * its revision and whether changes are pending (`autoSyncStatus`).
 */
import type { GraphProgress } from "./commands.js";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import {
  changesWalkRules,
  keepKnownFiles,
  askRewalk,
  captureLive,
  countNotice,
  liveInventory,
  liveSource,
  noticeChange,
  registerSource,
  unregisterSource,
  type InventorySnapshot,
  type InventorySource,
  type LiveInventory,
} from "./live-inventory.js";
import type { LanguageRegistry } from "./registry.js";
import { sameFilterInputs, type SourceFilter } from "./source-filter.js";
import {
  acquireLease,
  leaseRenewMs,
  releaseLease,
  renewLease,
  syncLease,
  type SyncLease,
} from "./sync-lease.js";
import {
  caughtUp,
  closeWatch,
  watchHolds,
  watchProject,
  type ProjectWatch,
} from "./watch.js";

export type AutoSyncMode =
  /** Not started, or opted out (`PYMTHEG_AUTO_SYNC=0`, `graph.autoSync`). */
  | "off"
  /** Watching the tree and syncing every change. */
  | "watching"
  /** Another process holds the lease and syncs (`holder`). */
  | "reading"
  /** The tree cannot be watched (`reason`): queries sync on demand. */
  | "on-demand";

/** What an answer reports about auto-sync. */
export interface AutoSyncStatus {
  mode: AutoSyncMode;
  /** Changes noticed and not yet in the index. */
  pending: boolean;
  /** Why the tree is not watched (on-demand). */
  reason?: string;
  /** The process that syncs, when another one does. */
  holder?: { pid: number; host: string };
  /** Where the running sync is (its files and phase), while one runs. */
  progress?: GraphProgress;
  /** What that sync said so far (little memory, say). */
  notices?: readonly string[];
  /** The answers are complete, and a second Rust run is looking at code
   * behind features. */
  secondRun?: true;
}

/** The longest wait after failed syncs in a row (ms). */
const longestRetryMs = 60_000;

export interface AutoSyncOptions {
  registry: LanguageRegistry;
  /** The project's source filter (ignore rules and `graph.exclude`). */
  loadFilter: () => Promise<SourceFilter>;
  /** The lease file (in the project's rebuildable storage). */
  leasePath: string;
  /** Where the files read are kept for a warm start (known-files.ts), if anywhere. */
  knownPath?: string;
  /**
   * Indexes the tree as the snapshot holds it, checked against the shared
   * notice counter (`inventory.counter`): the host runs it in its worker.
   */
  runSync: (snapshot: InventorySnapshot, counter: Int32Array) => Promise<void>;
  /** Told whenever the status changes. */
  onStatus?: (status: AutoSyncStatus) => void;
  /** Quiet time after the last notice before a sync starts (ms). */
  settleMs?: number;
  /** The longest a notice waits for its sync, however busy the tree (ms). */
  maxWaitMs?: number;
  /** How often a reader tries to take the lease over (ms). */
  retryMs?: number;
  /**
   * Another index of the whole tree the host is running (the Rust toolchain
   * route): a sync waits for it rather than both writing the store.
   */
  busy?: () => Promise<unknown> | undefined;
  /** Ends work of the host's that gives way to what is about to be indexed;
   * nothing is indexed until it settles. */
  yields?: () => Promise<void>;
  /** Whether such work is running. */
  second?: () => boolean;
}

export interface AutoSync {
  readonly root: string;
  readonly options: AutoSyncOptions;
  readonly inventory: LiveInventory;
  /** The inventory as this process's commands read it (registered while watched). */
  readonly source: InventorySource;
  readonly lease: SyncLease;
  watch: ProjectWatch | undefined;
  mode: AutoSyncMode;
  reason: string | undefined;
  /** Changes noticed since the last sync's snapshot. */
  pending: boolean;
  /** The sync running now. */
  syncing: Promise<void> | undefined;
  /** The running sync's progress, as its host reports it. */
  progress: GraphProgress | undefined;
  /** What it said so far, as its host keeps it. */
  notices: readonly string[];
  /** Its writing part (capture and index), once it has started. */
  writing: Promise<void> | undefined;
  /** Explicit index runs holding auto-sync (`holdAutoSync`). */
  holds: number;
  /** The settle timer, and when the oldest unsynced notice came. */
  timer: ReturnType<typeof setTimeout> | undefined;
  firstNotice: number | undefined;
  /** Syncs failed in a row, with no change noticed since (`retry`). */
  failures: number;
  /** Lease renewal (holder) or takeover attempts (reader). */
  heartbeat: ReturnType<typeof setInterval> | undefined;
  closed: boolean;
  /** The inventory's filter last compared with the watch's (`captureWatched`). */
  filterCompared: SourceFilter | undefined;
}

/** Whether auto-sync is opted out by the environment. */
export const autoSyncDisabled = (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean =>
  ["0", "false", "off", "no"].includes(
    (environment.PYMTHEG_AUTO_SYNC ?? "").toLowerCase(),
  );

export function startAutoSync(
  root: string,
  options: AutoSyncOptions,
): AutoSync {
  const inventory = liveInventory(
    root,
    options.registry,
    options.loadFilter,
    options.knownPath,
  );
  const sync: AutoSync = {
    root,
    options,
    inventory,
    source: {
      ...liveSource(inventory),
      capture: (signal) => captureWatched(sync, signal),
      settled: async () => {
        await noticedSoFar(sync);
        const status = autoSyncStatus(sync);
        return !sync.closed && status.mode === "watching" && !status.pending;
      },
    },
    lease: syncLease(options.leasePath),
    watch: undefined,
    mode: "off",
    reason: undefined,
    pending: false,
    syncing: undefined,
    progress: undefined,
    notices: [],
    writing: undefined,
    holds: 0,
    timer: undefined,
    firstNotice: undefined,
    failures: 0,
    heartbeat: undefined,
    closed: false,
    filterCompared: undefined,
  };
  void claim(sync);
  sync.heartbeat = setInterval(() => beat(sync), heartbeatMs(sync));
  sync.heartbeat.unref?.();
  return sync;
}

/** Settles once every edit made before the call has been noticed, so that
 * what is said of pending changes holds for them (`caughtUp`). Where that
 * cannot be told the whole tree counts as changed. */
export async function noticedSoFar(sync: AutoSync): Promise<void> {
  if (sync.watch && !(await caughtUp(sync.watch)) && !sync.closed)
    notice(sync, "");
}

export function stopAutoSync(sync: AutoSync): void {
  sync.closed = true;
  if (sync.timer) clearTimeout(sync.timer);
  if (sync.heartbeat) clearInterval(sync.heartbeat);
  if (sync.watch) closeWatch(sync.watch);
  sync.watch = undefined;
  unregisterSource(sync.root, sync.source);
  // What was read since the last walk, for the next start.
  if (sync.inventory.knownLoaded) keepKnownFiles(sync.inventory);
  releaseLease(sync.lease);
  sync.mode = "off";
}

/** The inventory source a command reads the tree from, while watched. */
export function watchedSource(sync: AutoSync | undefined) {
  return sync && !sync.closed && sync.watch ? sync.source : undefined;
}

export function autoSyncStatus(sync: AutoSync | undefined): AutoSyncStatus {
  if (!sync || sync.closed) return { mode: "off", pending: false };
  if (sync.mode === "reading") {
    const shared = sharedState(sync.lease.path);
    return {
      mode: "reading",
      pending: shared?.pending ?? false,
      ...(shared ? { holder: { pid: shared.pid, host: shared.host } } : {}),
    };
  }
  return {
    mode: sync.mode,
    // While watching, no watcher means a rewatch gap: edits go unnoticed.
    // Nor while its watches are being set or set again (an overflow's
    // recovery closes them all until its root is noticed).
    pending:
      sync.pending ||
      !!sync.syncing ||
      (sync.mode === "watching" && (!sync.watch || !watchHolds(sync.watch))),
    ...(sync.reason ? { reason: sync.reason } : {}),
    ...(sync.syncing && sync.progress ? { progress: sync.progress } : {}),
    ...(sync.syncing && sync.notices.length ? { notices: sync.notices } : {}),
    ...(sync.options.second?.() ? { secondRun: true as const } : {}),
  };
}

const heartbeatMs = (sync: AutoSync) =>
  Math.min(leaseRenewMs, sync.options.retryMs ?? 5_000);

/** The holder renews its lease; a reader tries to take it over. */
function beat(sync: AutoSync): void {
  if (sync.closed) return;
  if (sync.lease.held) {
    // Taken over (this process was thought gone): read from now on.
    if (!renewLease(sync.lease) && sync.mode === "watching")
      setMode(sync, "reading");
    return;
  }
  if (sync.mode === "reading" && takeLease(sync)) {
    // What the previous holder had not synced is synced now. Pending is set
    // before "watching" is published, so no reader sees the index as
    // current before that sync.
    sync.pending = true;
    setMode(sync, "watching");
    schedule(sync, 0);
  }
}

/** Takes the lease; storage that cannot be written ends watching, with why. */
function takeLease(sync: AutoSync): boolean {
  try {
    return acquireLease(sync.lease);
  } catch (error) {
    unwatch(sync, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** Starts watching; syncs if it can take the lease, else reads. */
async function claim(sync: AutoSync): Promise<void> {
  if (sync.closed) return;
  const filter = await sync.options.loadFilter();
  const watch = await watchProject(
    sync.root,
    filter,
    (path) => notice(sync, path),
    (reason) => unwatch(sync, reason),
  );
  if (sync.closed) {
    if (!("unavailable" in watch)) closeWatch(watch);
    return;
  }
  if ("unavailable" in watch) {
    unwatch(sync, watch.unavailable);
    return;
  }
  sync.watch = watch;
  // The first capture reads the whole tree: changes made while nothing
  // watched are found by it.
  askRewalk(sync.inventory);
  registerSource(sync.root, sync.source);
  if (!takeLease(sync)) {
    // Not watched any more when the lease cannot be written (takeLease).
    if (sync.watch) setMode(sync, "reading");
    return;
  }
  // The first sync is pending before "watching" is published (see beat).
  sync.pending = true;
  setMode(sync, "watching");
  schedule(sync, 0);
}

/** Watching has stopped: queries sync on demand, and say why. */
function unwatch(sync: AutoSync, reason: string): void {
  if (sync.watch) closeWatch(sync.watch);
  sync.watch = undefined;
  unregisterSource(sync.root, sync.source);
  sync.reason = reason;
  sync.pending = false;
  releaseLease(sync.lease);
  setMode(sync, "on-demand");
}

function notice(sync: AutoSync, path: string): void {
  if (sync.closed || !sync.watch) return;
  sync.failures = 0;
  noticeChange(sync.inventory, path);
  // New ignore rules change what is watched as well as what is indexed.
  if (changesWalkRules(path)) void rewatch(sync);
  if (sync.mode !== "watching") return;
  if (!sync.pending) {
    sync.pending = true;
    publish(sync);
  }
  schedule(sync, settleMs(sync));
}

/** Syncs with nothing edited: the graph was left incomplete. */
export function syncAgain(sync: AutoSync): void {
  if (sync.closed || sync.mode !== "watching") return;
  sync.pending = true;
  publish(sync);
  schedule(sync, 0);
}

const settleMs = (sync: AutoSync) => sync.options.settleMs ?? 150;

/** Starts (or delays) the next sync: after a quiet `settleMs`, at most `maxWaitMs` after the first notice. */
function schedule(sync: AutoSync, quietMs: number): void {
  const now = Date.now();
  sync.firstNotice ??= now;
  const latest = sync.firstNotice + (sync.options.maxWaitMs ?? 1_000);
  if (sync.timer) clearTimeout(sync.timer);
  sync.timer = setTimeout(
    () => void run(sync),
    Math.max(0, Math.min(now + quietMs, latest) - now),
  );
  sync.timer.unref?.();
}

/**
 * Starts a failed sync again: after `settleMs`, and twice as long after each
 * further failure, as what makes it fail (a full disk, a damaged
 * installation) may last. A change noticed meanwhile is synced at once.
 */
function retry(sync: AutoSync): void {
  const wait = settleMs(sync) * 2 ** (sync.failures - 1);
  sync.timer = setTimeout(() => void run(sync), Math.min(wait, longestRetryMs));
  sync.timer.unref?.();
}

/**
 * Holds auto-sync for an explicit index of the same store, so the two do
 * not take the store from each other (C-62) with neither finishing: once
 * no sync is writing it resolves, and no sync starts until the returned
 * release. What changes meanwhile, or failed before, is synced after it.
 */
export async function holdAutoSync(sync: AutoSync): Promise<() => void> {
  sync.holds++;
  if (sync.failures) {
    // Not the long wait of a failed sync: the release starts one.
    clearTimeout(sync.timer);
    sync.timer = undefined;
    sync.failures = 0;
  }
  let held = true;
  await sync.writing?.catch(() => undefined);
  await sync.options.yields?.();
  return () => {
    if (!held) return;
    held = false;
    sync.holds--;
    if (!sync.holds && sync.pending && !sync.timer && !sync.syncing)
      schedule(sync, 0);
  };
}

async function run(sync: AutoSync): Promise<void> {
  sync.timer = undefined;
  if (sync.closed || sync.mode !== "watching" || sync.holds) return;
  if (sync.syncing) {
    // The running sync is followed by another for what it did not see.
    await sync.syncing.catch(() => undefined);
    if (!sync.timer && sync.pending) schedule(sync, 0);
    return;
  }
  sync.firstNotice = undefined;
  const task = (async () => {
    for (
      let other = sync.options.busy?.();
      other;
      other = sync.options.busy?.()
    )
      await other.catch(() => undefined);
    // Held meanwhile: the explicit index covers these changes; the release
    // starts a sync for any after it.
    if (sync.holds) return;
    const writing = (async () => {
      await sync.options.yields?.();
      const snapshot = await sync.source.capture(new AbortController().signal);
      sync.pending = false;
      await sync.options.runSync(snapshot, sync.inventory.counter);
      sync.failures = 0;
      if (Atomics.load(sync.inventory.counter, 0) !== snapshot.notices)
        sync.pending = true;
    })();
    sync.writing = writing;
    try {
      await writing;
    } finally {
      sync.writing = undefined;
    }
  })();
  sync.syncing = task;
  publish(sync);
  try {
    await task;
  } catch {
    // A failed or refused sync (a change during the run, C-62) is tried
    // again; the store is left as the index left it. The change's notice
    // set `failures` back, so a refused one does not wait longer.
    sync.pending = true;
    sync.failures++;
  } finally {
    sync.syncing = undefined;
    publish(sync);
    if (sync.pending && !sync.timer && !sync.holds && sync.mode === "watching")
      if (sync.failures) retry(sync);
      else schedule(sync, settleMs(sync));
  }
}

/**
 * A capture of the inventory. One that walked the whole tree loaded the
 * project's filter again; a watch armed under other rules (Git's tracked
 * files or exclude files, `graph.exclude`) misses what the new ones take,
 * such as a file added to Git under an ignored folder, so it watches again.
 */
async function captureWatched(
  sync: AutoSync,
  signal: AbortSignal,
): Promise<InventorySnapshot> {
  // Not a notice, which would start the next sync, and that one the next.
  if (sync.watch && !(await caughtUp(sync.watch))) askRewalk(sync.inventory);
  const snapshot = await captureLive(sync.inventory, signal);
  const { filter } = sync.inventory;
  if (sync.watch && filter !== sync.filterCompared) {
    sync.filterCompared = filter;
    if (!sameFilterInputs(sync.watch.filter, filter)) void rewatch(sync);
  }
  return snapshot;
}

/** Watches again under rules that have changed. */
async function rewatch(sync: AutoSync): Promise<void> {
  if (!sync.watch) return;
  closeWatch(sync.watch);
  sync.watch = undefined;
  publish(sync);
  const filter = await sync.options.loadFilter();
  const watch = await watchProject(
    sync.root,
    filter,
    (path) => notice(sync, path),
    (reason) => unwatch(sync, reason),
  );
  if ("unavailable" in watch) unwatch(sync, watch.unavailable);
  else if (sync.closed) closeWatch(watch);
  else {
    sync.watch = watch;
    // Nothing watched while the filter loaded: read the whole tree again,
    // and count it as a notice so a sync that captured before it is followed.
    askRewalk(sync.inventory);
    countNotice(sync.inventory);
    if (sync.mode !== "watching") return;
    sync.pending = true;
    publish(sync);
    schedule(sync, 0);
  }
}

function setMode(sync: AutoSync, mode: AutoSyncMode): void {
  if (mode !== "on-demand") sync.reason = undefined;
  sync.mode = mode;
  publish(sync);
}

/** Tells the host, and other processes through the lease file. */
function publish(sync: AutoSync): void {
  const status = autoSyncStatus(sync);
  if (sync.lease.held) writeSharedState(sync.lease.path, status);
  sync.options.onStatus?.(status);
}

function writeSharedState(path: string, status: AutoSyncStatus): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(
      temporary,
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        mode: status.mode,
        pending: status.pending,
      }) + "\n",
      { mode: 0o600 },
    );
    renameSync(temporary, path);
  } catch {
    // Readers then report the holder without its state.
  }
}

function sharedState(
  path: string,
): { pid: number; host: string; pending: boolean } | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as {
      pid?: unknown;
      host?: unknown;
      pending?: unknown;
    };
    return typeof value.pid === "number" && typeof value.host === "string"
      ? { pid: value.pid, host: value.host, pending: value.pending === true }
      : undefined;
  } catch {
    return undefined;
  }
}
