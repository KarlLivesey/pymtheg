// SPDX-License-Identifier: MIT
/**
 * Auto-sync: change notices for a project's tree. On Linux each folder the
 * index walk would enter gets its own watch (inotify watches one folder), so
 * ignored and always-excluded folders (node_modules, .git) cost nothing and
 * a new folder is watched as it appears. Elsewhere one recursive watch
 * covers the tree, and paths the walk would not take are dropped. The
 * project's settings file is watched too: it holds `graph.exclude`.
 *
 * Watching is refused, with the reason, where change events cannot be
 * trusted (network and FUSE filesystems) or the system's watch limit is
 * reached; the caller then syncs on demand. A notice says only that a path
 * may have changed: the inventory reads it again (live-inventory.ts).
 */
import { readFileSync, watch, type FSWatcher } from "node:fs";
import { folderIdentity } from "../shared/file-stat.js";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { layout } from "../storage/layout.js";
import { walkEntry, type SourceFilter } from "./source-filter.js";

/**
 * The most folders one project's watch takes (one inotify watch each). A
 * larger tree is synced on demand, so one project cannot use up the
 * system's watches.
 */
export const maxWatchedFolders = 100_000;

export interface ProjectWatch {
  readonly root: string;
  /** The rules a notice's path is judged by (they change with the settings). */
  filter: SourceFilter | undefined;
  /** One watch covers the whole tree: everywhere but on Linux. */
  readonly recursive: boolean;
  /** The folder that watch is set on, `root` or one above it, and where
   * marks are written, below it: this path followed by `.<pid>.<number>`. */
  readonly top: string;
  readonly markAt: string;
  /** Per watched folder ("" is the root), on Linux; one entry elsewhere. */
  readonly watchers: Map<string, FSWatcher>;
  readonly changed: (path: string) => void;
  readonly failed: (reason: string) => void;
  closed: boolean;
  /** Enter every folder, as a walk with no rules at all would (the design
   * folder's scan): none is skipped, not even an always-excluded one. */
  readonly everything: boolean;
  /** Each watched folder's identity (device and inode) when its watch was
   * set, the same just before and after: a watch follows its folder, so a
   * folder at that path now with another identity is not watched. */
  readonly identities: Map<string, string>;
  /** Walks setting watches under way (the first, and each folder that
   * appears): while one runs, a folder below one watched may not be
   * watched yet. And how many have ended: one that ended since a check
   * began may have watched what the check could not rely on. */
  walking: number;
  walksEnded: number;
  /** Looking again after events were lost (`relookAfterLoss`), one at a
   * time; another asked meanwhile runs once it ends. */
  relooking: Promise<void> | undefined;
  relookAgain: boolean;
  /** When it last did, and how long its owner's last walk of the tree took,
   * as the owner says: the next look keeps a gap (`lookGap`). */
  lookedAt: number;
  walkMs: number;
  /** Ends that gap, and how many wait for an answer: for them there is none. */
  endGap: (() => void) | undefined;
  awaited: number;
  /** Where one watch covers the whole tree: the events it was handed since it
   * last looked again (`burstEvents`). */
  events: number;
  /** Where its events come late (`caughtUp`): the marks written whose event
   * is awaited, by path; the last one under way, and the one after it, which
   * those that ask meanwhile share. */
  readonly marks: Map<string, (came: boolean) => void>;
  /** Set until the watch holds, where events come late: those of changes made
   * before it was set still arrive, and are none of its own. */
  setting: boolean;
  marking: Promise<boolean> | undefined;
  nextMark: Promise<boolean> | undefined;
}

/** Filesystems whose change events are not reliable (statfs magic numbers). */
const unreliable = new Map<number, string>([
  [0x6969, "NFS"],
  [0x517b, "SMB"],
  [0xff534d42, "CIFS"],
  [0xfe534d42, "SMB2"],
  [0x65735546, "FUSE"],
  [0x01021997, "9P"],
  [0x5346414f, "AFS"],
  [0x00c36400, "Ceph"],
]);

/**
 * Starts watching `root`, or returns why it cannot: then nothing is watched
 * and the caller syncs on demand.
 */
export async function watchProject(
  root: string,
  filter: SourceFilter | undefined,
  changed: (path: string) => void,
  failed: (reason: string) => void,
  {
    everything = false,
    top = root,
    markAt = join(root, layout.watchMark),
  }: { everything?: boolean; top?: string; markAt?: string } = {},
): Promise<ProjectWatch | { unavailable: string }> {
  try {
    const kind = unreliable.get(Number((await statfs(root)).type));
    if (kind)
      return {
        unavailable: `the project is on a ${kind} filesystem, whose change events are not reliable`,
      };
  } catch {
    // No statfs here: the watch itself decides.
  }
  const state: ProjectWatch = {
    root,
    filter,
    recursive: process.platform !== "linux",
    top,
    markAt,
    watchers: new Map(),
    changed,
    failed,
    closed: false,
    everything,
    identities: new Map(),
    walking: 0,
    walksEnded: 0,
    relooking: undefined,
    relookAgain: false,
    lookedAt: -Infinity,
    walkMs: 0,
    endGap: undefined,
    awaited: 0,
    events: 0,
    marks: new Map(),
    setting: false,
    marking: undefined,
    nextMark: undefined,
  };
  try {
    if (process.platform === "linux")
      await walking(state, () => watchTree(state, "", false));
    else {
      state.setting = true;
      watchRecursive(state);
    }
    // A walk of every folder has no rules to follow, so none to watch; and
    // a settings folder inside it is one of its own (`watchers` by path).
    if (!everything) watchSettings(state);
    if (state.recursive) {
      if (process.platform === "darwin") sharing.add(state);
      streamRebuilt(state);
      await clearMarks(markAt);
      const told = await mark(state, true);
      state.setting = false;
      // Not known which came before: the tree is noticed whole.
      if ((!told || state.events >= burstEvents) && !state.closed)
        state.changed("");
      state.events = 0;
    }
  } catch (error) {
    closeWatch(state);
    return { unavailable: await refusal(error) };
  }
  if (process.platform === "linux") live.add(state);
  return state;
}

/**
 * Linux: the events this thread's inotify queue delivered in one read of it
 * (libuv reads the queue until it is empty, each event's callback called in
 * turn, before the loop's next check phase). A queue that overflowed loses
 * every event past its limit (`fs.inotify.max_queued_events`), and nothing
 * says so: the kernel queues an IN_Q_OVERFLOW event, but its watch
 * descriptor is -1, which libuv finds no watcher for and drops as stale. An
 * overflow leaves the queue full, so the read after it delivers about the
 * limit: a read of half of it or more is taken as one, and every watch of
 * the thread is set again and notices its root (`relookAfterLoss`).
 */
const live = new Set<ProjectWatch>();
let delivered = 0;
let drainEnds: NodeJS.Immediate | undefined;
let overflowAt: number | undefined;
function counted(): void {
  delivered++;
  drainEnds ??= setImmediate(() => {
    const read = delivered;
    delivered = 0;
    drainEnds = undefined;
    overflowAt ??= Math.floor(queueLimit() / 2);
    if (read >= overflowAt) for (const state of [...live]) relook(state);
  });
}
/**
 * macOS: Node gathers all watches of a thread in one stream of events, made
 * anew whenever one is opened or closed (libuv's fsevents.c), and what changes
 * meanwhile is told to none of them. So each other watch looks again. Called
 * for every watch opened or closed, those of single folders too.
 */
const sharing = new Set<ProjectWatch>();
export function streamRebuilt(by?: ProjectWatch): void {
  for (const state of [...sharing])
    if (state !== by && !state.setting) relook(state);
}
/**
 * macOS drops events of a burst when they come faster than they are taken. It
 * says so, and that the tree must be read again, but libuv passes neither on
 * (`kFSEventsSystem` in its fsevents.c). So the tree is looked at again after
 * every so many events, those of ignored files too: a few times in an hour of
 * edits, and after each burst. Not after what Pymtheg writes itself.
 */
const burstEvents = 100;
const ownFolder = `${dirname(layout.settings)}/`;
/** The kernel's inotify queue limit (its default when it cannot be read). */
function queueLimit(): number {
  try {
    const limit = Number(
      readFileSync("/proc/sys/fs/inotify/max_queued_events", "utf8").trim(),
    );
    return Number.isSafeInteger(limit) && limit > 0 ? limit : 16_384;
  } catch {
    return 16_384;
  }
}
/** Watches `state` again after events were lost (`relookAfterLoss`):
 * one at a time, another asked meanwhile run once it ends. */
function relook(state: ProjectWatch): void {
  if (state.closed) return;
  if (state.relooking) {
    state.relookAgain = true;
    return;
  }
  state.relooking = (async () => {
    do {
      if (state.recursive) await lookGap(state);
      state.relookAgain = false;
      await relookAfterLoss(state);
      state.lookedAt = performance.now();
    } while (state.relookAgain && !state.closed);
  })().finally(() => {
    state.relooking = undefined;
  });
}
/**
 * The time between two looks, so that walks after them are a small share of a
 * long burst (an install): from one second to ten, by what a walk takes.
 * Whoever waits for an answer ends it (`looked`), and until the look the watch
 * does not hold.
 */
async function lookGap(state: ProjectWatch): Promise<void> {
  const gap = Math.min(10_000, Math.max(1_000, 20 * state.walkMs));
  const left = state.lookedAt + gap - performance.now();
  if (left <= 0 || state.awaited || state.closed) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((resolve) => {
    state.endGap = resolve;
    timer = setTimeout(resolve, left);
    timer.unref();
  });
  clearTimeout(timer);
  state.endGap = undefined;
}
/** After events were lost: every folder watched again (one made or replaced
 * meanwhile among them), then the root noticed, so what the watch's owner
 * holds of the tree is read again whole. A watch closed meanwhile stops:
 * its walk opens nothing once it is closed. */
async function relookAfterLoss(state: ProjectWatch): Promise<void> {
  if (state.closed) return;
  if (state.recursive) {
    // The one watch goes on once its stream is there again; a burst that has
    // not ended is waited for, but not for ever.
    for (let round = 0; round < 20 && !state.closed; round++) {
      state.events = 0;
      await mark(state, true);
      if (state.events < burstEvents) break;
    }
    if (!state.closed) state.changed("");
    return;
  }
  for (const watcher of state.watchers.values()) watcher.close();
  state.watchers.clear();
  state.identities.clear();
  try {
    await walking(state, () => watchTree(state, "", false));
  } catch (error) {
    fail(state, error);
    return;
  }
  if (state.closed) return;
  if (!state.everything) watchSettings(state);
  state.changed("");
}

/** Whether the watch holds every folder now: not closed, with no walk
 * setting watches and no recovery after an overflow under way (one closes
 * every watch until its root is noticed). */
export const watchHolds = (state: ProjectWatch): boolean =>
  !state.closed && !state.relooking && state.walking === 0;

/** Settles once the tree is not being looked at again. */
async function looked(state: ProjectWatch): Promise<void> {
  state.awaited++;
  state.endGap?.();
  try {
    while (state.relooking) await state.relooking;
  } finally {
    state.awaited--;
  }
}

/** The longest a mark's event is waited for: a hang backstop. */
const markLimitMs = 10_000;
/** After this long without it another mark is written: the first one's event
 * can be lost (`streamRebuilt`). */
const markAgainMs = 250;
let marksMade = 0;

/**
 * Settles once every change made before the call has been noticed; false when
 * that cannot be told. On Linux their events are in this process already, and
 * one turn of the event loop hands them over. Elsewhere the system gathers
 * events and delivers them later (macOS after some 50 ms), in the order of the
 * changes. So a file of our own is written in the tree, and its event awaited.
 */
export async function caughtUp(state: ProjectWatch): Promise<boolean> {
  if (!state.recursive)
    return new Promise((resolve) => setImmediate(() => resolve(true)));
  // What was lost is noticed as its end.
  await looked(state);
  // One that is under way may have been written before this change was made.
  const came = await (state.nextMark ??= (
    state.marking ?? Promise.resolve(true)
  ).then(() => {
    state.nextMark = undefined;
    return (state.marking = mark(state).finally(() => {
      state.marking = undefined;
    }));
  }));
  // What came before the mark can have been a burst.
  await looked(state);
  return came;
}

/**
 * Writes marks until the event of one comes; false when none does, or, unless
 * `any` will do, when it is a later one's: events come in order, so the first
 * one's is lost, and others may be with it.
 */
async function mark(state: ProjectWatch, any = false): Promise<boolean> {
  if (state.closed) return false;
  const written: string[] = [];
  let again: ReturnType<typeof setInterval> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const write = async (came: (first: boolean) => void) => {
    // A name of its own each time: events of one file can come as one.
    const file = `${state.markAt}.${process.pid}.${++marksMade}`;
    const first = !written.length;
    written.push(file);
    state.marks.set(pathIn(state.top, file), (seen) => came(seen && first));
    // Only the last folder is made, which a project with nothing indexed may
    // not have yet: a project deleted meanwhile stays deleted.
    await mkdir(dirname(file), { mode: 0o700 }).catch(() => {});
    await writeFile(file, "");
  };
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const came = (first: boolean) => resolve(!state.closed && (any || first));
      again = setInterval(() => void write(came).catch(reject), markAgainMs);
      limit = setTimeout(() => resolve(false), markLimitMs);
      write(came).catch(reject);
    });
  } catch {
    return false;
  } finally {
    clearInterval(again);
    clearTimeout(limit);
    for (const file of written) {
      state.marks.delete(pathIn(state.top, file));
      await rm(file, { force: true }).catch(() => {});
    }
  }
}

/** Removes the marks a process that ended meanwhile left. One another process
 * is waiting for may go too: its event comes all the same. */
async function clearMarks(mark: string): Promise<void> {
  for (const name of await readdir(dirname(mark)).catch(() => []))
    if (name.startsWith(`${basename(mark)}.`))
      await rm(join(dirname(mark), name), { force: true }).catch(() => {});
}

export function closeWatch(state: ProjectWatch): void {
  state.closed = true;
  state.endGap?.();
  for (const seen of [...state.marks.values()]) seen(false);
  live.delete(state);
  for (const watcher of state.watchers.values()) watcher.close();
  state.watchers.clear();
  state.identities.clear();
  if (sharing.delete(state)) streamRebuilt();
}

/** Why a watch could not be set, in words a user can act on. */
async function refusal(error: unknown): Promise<string> {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC") {
    const limit = await readFile(
      "/proc/sys/fs/inotify/max_user_watches",
      "utf8",
    )
      .then((text) => ` (fs.inotify.max_user_watches is ${text.trim()})`)
      .catch(() => "");
    return `the system's file watch limit was reached${limit}`;
  }
  if (code === "EWATCHCAP") return (error as Error).message;
  if (code === "EMFILE")
    return "the system's limit on open watches was reached (fs.inotify.max_user_instances)";
  return `the project could not be watched: ${error instanceof Error ? error.message : String(error)}`;
}

/** Stops for good and tells the caller, once. */
function fail(state: ProjectWatch, error: unknown): void {
  if (state.closed) return;
  closeWatch(state);
  void refusal(error).then(state.failed);
}

/** Linux: a watch on `folder` and every folder below it the walk enters. */
async function watchTree(
  state: ProjectWatch,
  folder: string,
  ignored: boolean,
): Promise<void> {
  if (state.closed || state.watchers.has(folder)) return;
  await watchWalkHooks.get(state.root)?.(folder);
  if (state.closed || state.watchers.has(folder)) return;
  if (state.watchers.size >= maxWatchedFolders)
    throw Object.assign(
      Error(`the project has more than ${maxWatchedFolders} folders to watch`),
      { code: "EWATCHCAP" },
    );
  const before = folderIdentity(join(state.root, folder));
  let watcher: FSWatcher;
  try {
    // A folder replaced by a link after its parent listed it is watched
    // through the link (the watch follows it): a race between the listing
    // and the watch, bounded by `maxWatchedFolders` like any folder.
    watcher = watch(join(state.root, folder), (event, name) => {
      counted();
      noticed(state, folder, ignored, event, name);
    });
  } catch (error) {
    // Gone since its parent listed it (a tree replaced while it is walked):
    // its parent's notice of it reads it again. Only the root's absence, or
    // an error that means watching cannot work, ends the watch.
    const code = (error as NodeJS.ErrnoException).code;
    if (folder && (code === "ENOENT" || code === "ENOTDIR")) return;
    throw error;
  }
  watcher.on("error", (error) => {
    // A deleted folder's watch ends: its parent reported the deletion.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      watcher.close();
      // Unless a folder made again at its path is watched by now.
      if (state.watchers.get(folder) === watcher) {
        state.watchers.delete(folder);
        state.identities.delete(folder);
      }
    } else fail(state, error);
  });
  state.watchers.set(folder, watcher);
  const after = folderIdentity(join(state.root, folder));
  if (before !== null && before === after) state.identities.set(folder, after);
  const entries = await readdir(join(state.root, folder), {
    withFileTypes: true,
  }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    const decision = entered(state, path, entry.name, ignored);
    if (!decision.skip) await watchTree(state, path, decision.ignored);
  }
}

/** One event in a watched folder. */
function noticed(
  state: ProjectWatch,
  folder: string,
  ignored: boolean,
  event: string,
  name: string | Buffer | null,
): void {
  if (state.closed) return;
  if (name === null) {
    // The folder's events were dropped: read all of it again.
    state.changed(folder);
    return;
  }
  const entry = String(name);
  const path = folder ? `${folder}/${entry}` : entry;
  // A change to what a path holds that is not a watched folder (a file
  // written in place) is noticed at once: a folder that appears, or is made
  // again, arrives as a rename, so a change needs no look at what the path
  // is now. Enough on a rewrite of many files to matter (one stat each).
  if (event === "change" && !state.watchers.has(path))
    return state.changed(path);
  // A folder there now (never a link: the walk enters none) is noticed
  // once it is watched, so nothing written in it after its notice is
  // missed; anything else is noticed at once.
  if (folderIdentity(join(state.root, path)) !== null)
    return void enter(state, path, entry, ignored, event === "rename");
  // A watched folder moved out, or replaced by a file or link: its watches
  // (following the folder wherever it went) end.
  if (event === "rename" && state.watchers.has(path))
    unwatchFolder(state, path);
  state.changed(path);
}

/**
 * A folder that has just appeared, or changed, is watched as the walk would
 * enter it, then noticed. A folder made again at its path is another one,
 * which the old watches (following the old folder) never report, so they
 * are replaced: on any notice naming the folder itself (`named`: made,
 * removed or renamed), since a folder made again at once can take the
 * inode just freed; otherwise when its identity is not the one watched.
 */
async function enter(
  state: ProjectWatch,
  path: string,
  name: string,
  parentIgnored: boolean,
  named: boolean,
): Promise<void> {
  if (state.watchers.has(path)) {
    if (
      !named &&
      state.identities.get(path) === folderIdentity(join(state.root, path))
    )
      return state.changed(path);
    unwatchFolder(state, path);
  }
  // Noticed at once, so that while its watch is being set nothing takes
  // the watch's silence for no change (a folder moved in whole); and again
  // once it holds, for files written before it did.
  state.changed(path);
  const decision = entered(state, path, name, parentIgnored);
  if (!decision.skip)
    try {
      await walking(state, () => watchTree(state, path, decision.ignored));
    } catch (error) {
      fail(state, error);
    }
  state.changed(path);
}

/** `walk`, counted in `walking` while it runs and in `walksEnded` once it
 * has ended, however it ends. */
async function walking(state: ProjectWatch, walk: () => Promise<void>) {
  state.walking++;
  try {
    await walk();
  } finally {
    state.walking--;
    state.walksEnded++;
  }
}

/** Test hooks, none in use: by watched root, run as the walk comes to each
 * folder, before its watch is set, so a test can hold the walk there. */
export const watchWalkHooks = new Map<
  string,
  (path: string) => Promise<void>
>();

/** Ends the watches on `path` and every folder below it. */
function unwatchFolder(state: ProjectWatch, path: string): void {
  const below = `${path}/`;
  for (const [folder, watcher] of [...state.watchers])
    if (folder === path || folder.startsWith(below)) {
      watcher.close();
      state.watchers.delete(folder);
      state.identities.delete(folder);
    }
}

const pathIn = (folder: string, path: string) =>
  relative(folder, path).split(sep).join("/");

/** Elsewhere: one recursive watch, dropping paths the walk would not take. */
function watchRecursive(state: ProjectWatch): void {
  const before = folderIdentity(state.root);
  const inside = state.top === state.root ? "" : pathIn(state.top, state.root);
  const watcher = watch(state.top, { recursive: true }, (_event, name) => {
    if (state.closed) return;
    if (name === null) {
      if (!state.setting) state.changed("");
      return;
    }
    const full = String(name).split("\\").join("/");
    const seen = state.marks.get(full);
    if (seen) return seen(true);
    if (inside && !full.startsWith(`${inside}/`)) return;
    if (!full.startsWith(ownFolder)) state.events++;
    if (state.setting) return;
    if (state.events >= burstEvents && !state.relooking) relook(state);
    const path = inside ? full.slice(inside.length + 1) : full;
    if (state.everything || walked(state.filter, path)) state.changed(path);
  });
  watcher.on("error", (error) => fail(state, error));
  state.watchers.set("", watcher);
  const after = folderIdentity(state.root);
  if (before !== null && before === after) state.identities.set("", after);
}

/** Whether a watch enters the folder `name` at `path`: as the walk would,
 * or every folder (`everything`). */
const entered = (
  state: ProjectWatch,
  path: string,
  name: string,
  parentIgnored: boolean,
) =>
  state.everything
    ? { skip: false, ignored: false }
    : walkEntry(state.filter, path, name, true, parentIgnored);

/** Whether the walk can reach `path` through its folders. */
function walked(filter: SourceFilter | undefined, path: string): boolean {
  const parts = path.split("/");
  let ignored = false;
  for (let i = 0; i < parts.length - 1; i++) {
    const decision = walkEntry(
      filter,
      parts.slice(0, i + 1).join("/"),
      parts[i]!,
      true,
      ignored,
    );
    if (decision.skip) return false;
    ignored = decision.ignored;
  }
  return true;
}

/**
 * The project's settings (`graph.exclude`) and Git's own exclude file, in
 * folders no walk enters. (Git's global excludes file is read when the
 * rules are loaded; a change to it is seen when they are loaded again.)
 */
function watchSettings(state: ProjectWatch): void {
  for (const [folder, name, path] of [
    [".pymtheg", "settings.json", ".pymtheg/settings.json"],
    [".git/info", "exclude", ".git/info/exclude"],
  ] as const)
    try {
      // One watch a folder: a handle already set there stays the one.
      if (state.watchers.has(folder)) continue;
      const watcher = watch(join(state.root, folder), (_event, changed) => {
        counted();
        if (!state.closed && (changed === null || changed === name))
          state.changed(path);
      });
      watcher.on("error", () => watcher.close());
      state.watchers.set(folder, watcher);
    } catch {
      // No such folder yet: making it is a change in the root, which is
      // watched (a linked worktree's .git is a file: its rules are its
      // main checkout's).
    }
}
