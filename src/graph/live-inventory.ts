// SPDX-License-Identifier: MIT
/**
 * Auto-sync: the project's inventory (command-snapshot.ts) kept current from
 * change notices instead of a walk of the tree on every query. A notice names
 * a file or folder, relative to the root, that may have changed (a watcher's
 * event). The next capture reads only the noticed paths again, with the
 * walk's own rules, so the inventory it returns equals the one a full walk
 * would capture of the same tree. A notice that can change the rules
 * themselves (an ignore file, the project's settings) makes the next capture
 * walk the whole tree.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  captureFile,
  captureInventory,
  captureTree,
  type CapturedPath,
  type InventoryListing,
  type KnownFile,
} from "./command-snapshot.js";
import { loadKnownFiles, saveKnownFiles } from "./known-files.js";
import { compare } from "./identity.js";
import type { LanguageRegistry } from "./registry.js";
import { walkEntry, type SourceFilter } from "./source-filter.js";

export interface LiveInventory {
  readonly root: string;
  readonly registry: LanguageRegistry;
  /** The project's source filter, loaded again when its inputs change. */
  readonly loadFilter: () => Promise<SourceFilter>;
  filter: SourceFilter | undefined;
  /** Every claimed, context or refused file, by path. */
  readonly files: Map<string, CapturedPath>;
  /** Walked files no module claims (followed context files can be these). */
  readonly unclaimed: Set<string>;
  readonly symlinks: Set<string>;
  /** Paths noticed since the last capture that finished, each with the
   * count of its latest notice: a capture drops only what it read, so a path
   * noticed again meanwhile, or one a cancelled capture did not reach, is
   * read by the next. */
  readonly pending: Map<string, number>;
  /** The next capture walks the whole tree (`askRewalk`), and how many times
   * that was asked: a walk that finishes clears it only when not asked again
   * meanwhile, and a cancelled one leaves it. */
  rewalk: boolean;
  rewalkAsked: number;
  /**
   * Counts the notices taken so far, in memory a worker can share: a run
   * compares it with its snapshot's count to check its capture.
   */
  readonly counter: Int32Array;
  /**
   * Where the count is also written after each notice, for a sync run in
   * another process, which shares no memory with this one (`readNotices`).
   */
  noticesFile: string | undefined;
  /** The capture in progress, so captures never overlap. */
  busy: Promise<unknown> | undefined;
  /** This inventory's identity, carried by its snapshots. */
  readonly epoch: string;
  /** Files read, by stat key and hash: a walk takes an unchanged one unread. */
  known: Map<string, KnownFile>;
  /** Where `known` is kept between starts (rebuildable storage), if anywhere. */
  readonly knownPath: string | undefined;
  knownLoaded: boolean;
}

/** A capture of the tree, as `captureInventory` and its listing give it. */
export interface InventorySnapshot {
  files: CapturedPath[];
  unclaimed: string[];
  ignoredSymlinks: string[];
  /** `notices` when the capture was taken. */
  notices: number;
  /** The live inventory it came from (one per start): with `notices`, it
   * names this tree, so equal pairs are the same capture. */
  epoch?: string;
}

/** Paths whose change can change which files the walk takes. */
export const changesWalkRules = (path: string): boolean =>
  path.split("/").at(-1) === ".gitignore" ||
  path === ".git" ||
  path === ".git/info/exclude" ||
  path === ".pymtheg/settings.json" ||
  path === ".pymtheg";

export function liveInventory(
  root: string,
  registry: LanguageRegistry,
  loadFilter: () => Promise<SourceFilter>,
  knownPath?: string,
): LiveInventory {
  return {
    known: new Map(),
    knownPath,
    knownLoaded: false,
    root,
    registry,
    loadFilter,
    filter: undefined,
    files: new Map(),
    unclaimed: new Set(),
    symlinks: new Set(),
    pending: new Map(),
    rewalk: true,
    rewalkAsked: 1,
    counter: new Int32Array(new SharedArrayBuffer(4)),
    noticesFile: undefined,
    busy: undefined,
    epoch: randomUUID(),
  };
}

/** Records that `path` (relative to the root) may have changed. */
export function noticeChange(inventory: LiveInventory, path: string): void {
  const notices = countNotice(inventory);
  // The root itself (events lost): the whole tree is read again.
  if (path === "" || changesWalkRules(path)) askRewalk(inventory);
  else inventory.pending.set(path, notices);
  // Past `pendingPathsKept` paths, the next capture walks the whole tree
  // instead, which reads every one of them: kept per path, a process that
  // notices and never captures (a lease reader) would hold every path that
  // ever changed, a temporary file's unique name each time.
  if (inventory.pending.size > pendingPathsKept) {
    askRewalk(inventory);
    inventory.pending.clear();
  }
}

/** The most noticed paths an inventory keeps before it reads the whole
 * tree instead. A walk costs about what reading as many paths one by one
 * does, so past this the walk is no slower. */
export const pendingPathsKept = 10_000;

/** Counts a notice: the count in shared memory and the one written for a
 * sync in another process (`noticesFile`) move together, so a capture taken
 * now is current to both. Returns the new count. */
export function countNotice(inventory: LiveInventory): number {
  const notices = Atomics.add(inventory.counter, 0, 1) + 1;
  if (inventory.noticesFile) writeNotices(inventory.noticesFile, notices);
  return notices;
}

/** Has the next capture walk the whole tree. */
export function askRewalk(inventory: LiveInventory): void {
  inventory.rewalk = true;
  inventory.rewalkAsked++;
}

/** The tree as it stands: noticed paths read again, the rest as last captured. */
export async function captureLive(
  inventory: LiveInventory,
  signal: AbortSignal,
): Promise<InventorySnapshot> {
  while (inventory.busy) await inventory.busy.catch(() => undefined);
  const run = refresh(inventory, signal);
  inventory.busy = run;
  try {
    return await run;
  } finally {
    inventory.busy = undefined;
  }
}

async function refresh(
  inventory: LiveInventory,
  signal: AbortSignal,
): Promise<InventorySnapshot> {
  const notices = Atomics.load(inventory.counter, 0);
  // What this capture reads: dropped only once it has read it, so a
  // cancelled capture leaves it for the next, and a notice that comes
  // meanwhile is kept.
  const taken = new Map(inventory.pending);
  const done = () => {
    for (const [path, at] of taken)
      if (inventory.pending.get(path) === at) inventory.pending.delete(path);
  };
  if (inventory.rewalk) {
    const asked = inventory.rewalkAsked;
    inventory.filter = await inventory.loadFilter();
    const listing: InventoryListing = {
      discovered: 0,
      unclaimed: [],
      ignoredSymlinks: [],
    };
    // A warm start takes the files read before, unchanged, unread.
    if (!inventory.knownLoaded && inventory.knownPath)
      inventory.known = loadKnownFiles(inventory.knownPath);
    inventory.knownLoaded = true;
    const cache = {
      known: inventory.known,
      next: new Map<string, KnownFile>(),
    };
    const files = await captureInventory(
      inventory.root,
      inventory.registry,
      signal,
      listing,
      inventory.filter,
      cache,
    );
    inventory.known = cache.next;
    keepKnownFiles(inventory);
    inventory.files.clear();
    for (const file of files) inventory.files.set(file.path, file);
    replace(inventory.unclaimed, listing.unclaimed);
    replace(inventory.symlinks, listing.ignoredSymlinks);
    if (inventory.rewalkAsked === asked) inventory.rewalk = false;
    done();
  } else {
    const paths = [...taken.keys()].sort(compare);
    for (const path of paths) {
      await recapture(inventory, path, signal);
      // Each read once recaptured: a cancel past it keeps the rest.
      if (inventory.pending.get(path) === taken.get(path))
        inventory.pending.delete(path);
    }
  }
  return {
    files: [...inventory.files.values()].sort((a, b) =>
      compare(a.path, b.path),
    ),
    unclaimed: [...inventory.unclaimed].sort(compare),
    ignoredSymlinks: [...inventory.symlinks].sort(compare),
    notices,
    epoch: inventory.epoch,
  };
}

function replace(set: Set<string>, values: readonly string[]): void {
  set.clear();
  for (const value of values) set.add(value);
}

/** Drops what the inventory holds at or below `path`. */
function drop(inventory: LiveInventory, path: string): void {
  const below = `${path}/`;
  const gone = (item: string) => item === path || item.startsWith(below);
  for (const key of [...inventory.files.keys()])
    if (gone(key)) inventory.files.delete(key);
  for (const key of [...inventory.unclaimed])
    if (gone(key)) inventory.unclaimed.delete(key);
  for (const key of [...inventory.symlinks])
    if (gone(key)) inventory.symlinks.delete(key);
  for (const key of [...inventory.known.keys()])
    if (gone(key)) inventory.known.delete(key);
}

/** Keeps the files read so far for the next start (when it has a place). */
export function keepKnownFiles(inventory: LiveInventory): void {
  if (inventory.knownPath) saveKnownFiles(inventory.knownPath, inventory.known);
}

/** Reads `path` again as the walk reaches it: through its folders' rules. */
async function recapture(
  inventory: LiveInventory,
  path: string,
  signal: AbortSignal,
): Promise<void> {
  const { root, registry, filter } = inventory;
  drop(inventory, path);
  const parts = path.split("/");
  let ignored = false;
  for (let i = 0; i < parts.length - 1; i++) {
    const folder = parts.slice(0, i + 1).join("/");
    let stats;
    try {
      stats = await lstat(join(root, folder));
    } catch {
      return;
    }
    // The walk never enters a linked folder.
    if (!stats.isDirectory()) return;
    const decision = walkEntry(filter, folder, parts[i]!, true, ignored);
    if (decision.skip) return;
    ignored = decision.ignored;
  }
  let stats;
  try {
    stats = await lstat(join(root, path));
  } catch {
    return;
  }
  if (stats.isSymbolicLink()) {
    inventory.symlinks.add(path);
    return;
  }
  const decision = walkEntry(
    filter,
    path,
    parts.at(-1)!,
    stats.isDirectory(),
    ignored,
  );
  if (decision.skip) return;
  const listing: InventoryListing = {
    discovered: 0,
    unclaimed: [],
    ignoredSymlinks: [],
  };
  if (stats.isDirectory()) {
    const files: CapturedPath[] = [];
    await captureTree(
      root,
      registry,
      signal,
      files,
      path,
      decision.ignored,
      listing,
      filter,
      undefined,
      { known: inventory.known, next: inventory.known },
    );
    for (const file of files) inventory.files.set(file.path, file);
  } else if (stats.isFile()) {
    const file = await captureFile(
      root,
      registry,
      signal,
      path,
      listing,
      undefined,
      { known: inventory.known, next: inventory.known },
    );
    if (file) inventory.files.set(file.path, file);
  }
  for (const item of listing.unclaimed) inventory.unclaimed.add(item);
  for (const item of listing.ignoredSymlinks) inventory.symlinks.add(item);
}

/** Where a command takes the tree from. */
export interface TreeSource {
  capture(signal: AbortSignal): Promise<InventorySnapshot>;
  /** The notice count a capture is checked against; a source without one
   * has the tree walked again for that check. */
  notices?(): number;
  /** Names the tree it gives when that cannot change (a fixed snapshot). */
  key?(): string | undefined;
}

/** A tree that is watched: captured without a walk. */
export interface InventorySource extends TreeSource {
  notices(): number;
  /** Whether the tree is watched and every change noticed is in the index
   * (none pending or being synced): while it holds, the index answers for
   * the tree as it is. */
  settled?(): boolean | Promise<boolean>;
}

export const liveSource = (inventory: LiveInventory): InventorySource => ({
  capture: (signal) => captureLive(inventory, signal),
  notices: () => Atomics.load(inventory.counter, 0),
});

/** The tree walked at every capture: a file is read and hashed once, and
 * taken unread by later captures while its stat key is the same, also by those
 * of the next command, for which what was read is kept in `record`. */
export function walkedSource(
  root: string,
  registry: LanguageRegistry,
  filter: SourceFilter,
  /** `fresh`: every file is read; `keep`: what was read is written there. */
  record?: { path: string; fresh: boolean; keep: boolean },
): TreeSource {
  let known: ReadonlyMap<string, KnownFile> | undefined;
  /** What the record holds. */
  let kept: ReadonlyMap<string, KnownFile> = new Map();
  return {
    capture: async (signal) => {
      if (!known) {
        if (record && !record.fresh) kept = loadKnownFiles(record.path);
        known = kept;
      }
      const listing: InventoryListing = {
        discovered: 0,
        unclaimed: [],
        ignoredSymlinks: [],
      };
      const next = new Map<string, KnownFile>();
      const cache = { known, next };
      const files = await captureInventory(
        root,
        registry,
        signal,
        listing,
        filter,
        cache,
      );
      // At a project's first index its folder is only made later.
      if (record?.keep && !sameFiles(kept, next))
        if (saveKnownFiles(record.path, next)) kept = next;
      known = next;
      const { unclaimed, ignoredSymlinks } = listing;
      return { files, unclaimed, ignoredSymlinks, notices: 0 };
    },
  };
}

/** Whether a record of these files would say what the one of those says. */
const sameFiles = (
  known: ReadonlyMap<string, KnownFile>,
  next: ReadonlyMap<string, KnownFile>,
) =>
  [...known.keys()].every((path) => next.get(path)?.stat) &&
  [...next].every(([path, file]) => !file.stat || known.get(path) === file);

/**
 * Writes the notice count where another process reads it: whole, by a
 * rename, so a reader sees one count or the next, never part of one.
 */
export function writeNotices(path: string, notices: number): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, String(notices));
    renameSync(temporary, path);
  } catch {
    // Not written: no count is safer than an old one (`readNotices`).
    try {
      rmSync(path, { force: true });
    } catch {
      // Left as it was.
    }
  }
}
/** The count `writeNotices` last wrote, or -1 when there is none to read
 * (no snapshot has that count, so the capture is not current). */
export function readNotices(path: string): number {
  try {
    const notices = Number(readFileSync(path, "utf8"));
    return Number.isSafeInteger(notices) ? notices : -1;
  } catch {
    return -1;
  }
}

/** A snapshot taken elsewhere (a worker's), checked against shared notices,
 * or (another process) against the count in `noticesFile`. */
export const fixedSource = (
  snapshot: InventorySnapshot,
  counter: Int32Array,
  noticesFile?: string,
): InventorySource => ({
  capture: () => Promise.resolve(snapshot),
  notices: () =>
    noticesFile ? readNotices(noticesFile) : Atomics.load(counter, 0),
  key: () =>
    snapshot.epoch === undefined
      ? undefined
      : `${snapshot.epoch}:${snapshot.notices}`,
});

/** The tree's inventory: the source's, or a walk's when it fails. */
export async function inventoryOf(
  root: string,
  registry: LanguageRegistry,
  signal: AbortSignal,
  listing: InventoryListing | undefined,
  sourceFilter: SourceFilter,
  source: TreeSource,
): Promise<CapturedPath[]> {
  let snapshot: InventorySnapshot | undefined;
  try {
    snapshot = await source.capture(signal);
  } catch {
    // The source is gone (a daemon stopped): the tree is walked instead.
    signal.throwIfAborted();
  }
  if (!snapshot)
    return captureInventory(root, registry, signal, listing, sourceFilter);
  if (listing) {
    listing.discovered += snapshot.files.length + snapshot.unclaimed.length;
    for (const path of snapshot.unclaimed)
      if (!listing.only || listing.only.has(path)) listing.unclaimed.push(path);
    if (!listing.only)
      for (const path of snapshot.ignoredSymlinks)
        listing.ignoredSymlinks.push(path);
  }
  return snapshot.files;
}

/**
 * The live inventories this process keeps, by project root: a command run
 * in this process without its own source reads the tree from one (a
 * planning or link read, say, while the MCP server or Studio watches).
 */
const registered = new Map<string, InventorySource>();

export function registerSource(root: string, source: InventorySource): void {
  registered.set(root, source);
}

export function unregisterSource(root: string, source: InventorySource): void {
  if (registered.get(root) === source) registered.delete(root);
}

export const registeredSource = (root: string): InventorySource | undefined =>
  registered.get(root);
