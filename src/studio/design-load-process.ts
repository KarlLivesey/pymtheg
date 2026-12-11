// SPDX-License-Identifier: MIT
/** Studio's start-up design load in a process of its own
 * (design-load-child.ts): the load's long synchronous stretches (the folder
 * read, the save in one transaction) run there, so Studio's server answers
 * its page and every other request meanwhile. The child is started first
 * (`forkDesignLoad`), so its start overlaps Studio's own, and is told the
 * checkout to load once Studio watches its folder (`runDesignLoad`). It
 * takes the same design lock as any load; its waits for it count as this
 * process's (design-lock.ts), so a reader here sees them as it would its
 * own. It returns its memory when it ends. Only an outcome the child
 * finished with is returned: one that failed, stopped or never came is an
 * error, and the reads sharing it check on their own (design-sync.ts
 * `shareReadCheck`). */
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DesignLockWaiters } from "../architecture/design-lock.js";
import type { FolderRead } from "../architecture/design-vouch.js";
import {
  countDesignLockWait,
  designLockKey,
} from "../architecture/design-lock.js";

type LoadResult = "none" | "current" | "rebuilt" | "written";
type Loaded = { result: LoadResult; folders: readonly string[] };
export type DesignLoadMessage =
  | { ready: true }
  | { wait: { phase: keyof DesignLockWaiters; by: number } }
  | { result: LoadResult; folders: string[] }
  | { read: FolderRead }
  | { error: string };

/** A child that ended with no answer (it crashed, was killed or was
 * stopped): its load is not done, and says nothing of the folder, as a
 * load's own error (a folder it refuses) does. */
export class DesignLoadStopped extends Error {
  override name = "DesignLoadStopped";
}

/** A started child: told what to load, or to stop. */
export interface DesignLoad {
  child: ChildProcess;
  /** The child listens for what it is told (it says when): a "go" told
   * before is sent then, since a message sent earlier would be lost. */
  ready: boolean;
  /** The checkout told to load, if any. */
  go: string | null;
  /** Told to stop: sent if it listens, otherwise it is ended. */
  stopped: boolean;
  /** The lock name its waits are counted against (`designLockKey`),
   * resolved once when it is told to load. */
  lockKey: string | null;
  /** SIGKILL after SIGTERM, when it was ended at once. */
  killTimer: NodeJS.Timeout | null;
  /** Ending at once, a grace after a stop it was told. */
  endTimer: NodeJS.Timeout | null;
  /** Its outcome: rejects unless it finished the load and exited cleanly. */
  ended: Promise<Loaded>;
  /** Told what the child read of the folder it loads, once it has. */
  read: ((folder: FolderRead) => void) | null;
}

/** Options that size V8's heap or its growth, or make V8 refuse a flag
 * given twice, by name. */
const heapOptions = new Set([
  "max-heap-size",
  "max-old-space-size",
  "max-old-space-size-percentage",
  "max-semi-space-size",
  "min-semi-space-size",
  "max-young-generation-size",
  "initial-heap-size",
  "initial-old-space-size",
  "semi-space-growth-factor",
  "heap-growing-percent",
  "abort-on-contradictory-flags",
]);
/** An option's name as Node and V8 read it: quotes (NODE_OPTIONS may quote
 * one) and its value left out, one or two leading dashes, `_` and `-` one. */
const optionName = (option: string) =>
  option
    .replace(/^"(.*)"$/, "$1")
    .split("=")[0]!
    .replace(/^--?/, "")
    .replace(/_/g, "-");
const setsHeap = (options: readonly string[]) =>
  options.some((option) => heapOptions.has(optionName(option)));

/** The child's Node options: this process's own, as `fork` gives by
 * default, with a small young generation and a slower-growing old one: the
 * load's short-lived objects are collected sooner, and a full collection
 * comes before the heap is half as large again as what it kept, which
 * lowers its peak for a little more time. Only
 * when nothing else sizes the heap (here or in NODE_OPTIONS): a size of
 * ours beside the user's can contradict it, and V8 then stops the child
 * before it runs. */
const childExecArgv = (): string[] =>
  setsHeap(process.execArgv) ||
  setsHeap((process.env.NODE_OPTIONS ?? "").split(/\s+/))
    ? [...process.execArgv]
    : [
        ...process.execArgv,
        "--max-semi-space-size=4",
        "--heap-growing-percent=50",
      ];

/** How long an ended child has between SIGTERM and SIGKILL, as for other
 * child processes (backends/process.ts). */
const killGraceMs = 100;

/** Starts the child; it waits to be told what to load. One that cannot
 * be started at all (this process may not start children, say) throws
 * `DesignLoadStopped`: nothing was loaded, and nothing said of the folder. */
export function forkDesignLoad(): DesignLoad {
  forked++;
  let child: ChildProcess;
  try {
    // Our own script, with nothing the project chooses: no shell, no
    // arguments; the checkout comes later, from this process.
    child = fork(
      fileURLToPath(new URL("./design-load-child.js", import.meta.url)),
      [],
      {
        // No stdout: the MCP server's is its protocol stream.
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        execArgv: childExecArgv(),
      },
    );
  } catch (error) {
    throw new DesignLoadStopped(
      `The design load did not start (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  // The child's waits as this process's, taken back when it ends.
  const waiting: DesignLockWaiters = { queued: 0, polling: 0 };
  let answer: DesignLoadMessage | undefined;
  const load: DesignLoad = {
    child,
    ready: false,
    go: null,
    stopped: false,
    lockKey: null,
    killTimer: null,
    endTimer: null,
    read: null,
    ended: new Promise((resolve, reject) => {
      let done = false;
      const ended = (clean: boolean, why: string) => {
        if (done) return;
        done = true;
        // Never resolves a path again (the checkout may be gone), and a
        // failure here does not end Studio.
        try {
          for (const phase of ["queued", "polling"] as const)
            if (waiting[phase] && load.lockKey)
              countDesignLockWait(load.lockKey, phase, -waiting[phase]);
        } catch {
          // Counts for tests only.
        }
        // Only a load the child finished and then exited cleanly after.
        if (clean && answer && "result" in answer)
          resolve({ result: answer.result, folders: answer.folders });
        else
          reject(
            answer && "error" in answer
              ? Error(answer.error)
              : new DesignLoadStopped(
                  `The design load stopped before it ended (${why})`,
                ),
          );
      };
      // Ended once its channel is closed too, not at its exit: every
      // message it sent (its last waits, its result) has been received by
      // then, so none is counted or taken after it ends.
      child.once("close", (code, signalName) => {
        if (load.killTimer) clearTimeout(load.killTimer);
        if (load.endTimer) clearTimeout(load.endTimer);
        ended(code === 0 && !signalName, signalName ?? `exit ${code}`);
      });
      // A child that never started has no close of its own; a send that
      // failed as it ended changes nothing (its close ends it).
      child.on("error", (error) => {
        if (child.pid === undefined) ended(false, error.message);
      });
    }),
  };
  // A load never run (Studio's start failed) ends unread.
  load.ended.catch(() => undefined);
  child.on("message", (message: DesignLoadMessage) => {
    if ("ready" in message) {
      load.ready = true;
      if (load.go !== null && !load.stopped) send(load, { go: load.go });
    } else if ("read" in message) load.read?.(message.read);
    else if ("wait" in message) {
      waiting[message.wait.phase] += message.wait.by;
      if (load.lockKey)
        countDesignLockWait(load.lockKey, message.wait.phase, message.wait.by);
    } else answer = message;
  });
  return load;
}

/** Ends the child at once: SIGTERM, then SIGKILL after a grace. */
function endAtOnce(load: DesignLoad) {
  const kill = (signal: NodeJS.Signals) => {
    try {
      load.child.kill(signal);
    } catch {
      // Already gone.
    }
  };
  kill("SIGTERM");
  load.killTimer ??= setTimeout(() => kill("SIGKILL"), killGraceMs);
}

function send(load: DesignLoad, message: { go: string } | "stop") {
  if (load.child.connected) load.child.send(message);
}

/** Stops the child: told so when it listens, which ends a wait for the
 * design lock; ended at once a grace later if it has not ended (one busy
 * elsewhere, waiting on the planning store another connection holds, say:
 * its transaction rolls back), and at once when it does not listen (stopped
 * in a debugger, say). Its load is then not done. */
function stopDesignLoad(load: DesignLoad) {
  if (load.stopped) return;
  load.stopped = true;
  if (load.ready && load.child.connected) {
    send(load, "stop");
    load.endTimer = setTimeout(() => endAtOnce(load), killGraceMs);
  } else endAtOnce(load);
}

/** Children started, counted (for tests). */
let forked = 0;
export const designLoadsForked = () => forked;

/** `forkDesignLoad`, or why the child could not start: a load not done,
 * as one that stopped is. */
export function forkDesignLoadOr(): DesignLoad | DesignLoadStopped {
  try {
    return forkDesignLoad();
  } catch (error) {
    if (error instanceof DesignLoadStopped) return error;
    throw error;
  }
}

/** Tells the child to load `root`; `signal` stops it, and `read` is told
 * what it read of the folder, once it has. A child is told once. One that
 * could not start rejects as one that stopped. */
export function runDesignLoad(
  load: DesignLoad | DesignLoadStopped,
  root: string,
  signal: AbortSignal,
  read?: (folder: FolderRead) => void,
): Promise<Loaded> {
  if (load instanceof DesignLoadStopped) return Promise.reject(load);
  if (load.go !== null) throw Error("A design load child is told once");
  load.go = root;
  load.read = read ?? null;
  try {
    load.lockKey = designLockKey(root);
  } catch {
    // No such folder: its waits are not counted.
  }
  const stop = () => stopDesignLoad(load);
  if (signal.aborted) stop();
  else {
    signal.addEventListener("abort", stop, { once: true });
    void load.ended
      .catch(() => undefined)
      .finally(() => signal.removeEventListener("abort", stop));
    if (load.ready && !load.stopped) send(load, { go: root });
  }
  return load.ended;
}

/** Settles once the child listens, and so has been told to load if it was
 * told before; once it has ended (before this was asked, too) or never
 * started; or once `signal` is aborted. Its "ready" is handled only when
 * this process's event loop is free. */
export function designLoadListening(
  load: DesignLoad | DesignLoadStopped,
  signal?: AbortSignal,
): Promise<void> {
  if (load instanceof DesignLoadStopped || load.ready || signal?.aborted)
    return Promise.resolve();
  let heard!: (message: DesignLoadMessage) => void;
  let aborted!: () => void;
  const listening = new Promise<void>((resolve) => {
    heard = (message) => {
      if ("ready" in message) resolve();
    };
    aborted = resolve;
    load.child.on("message", heard);
    signal?.addEventListener("abort", aborted, { once: true });
  });
  const ended = load.ended.then(
    () => undefined,
    () => undefined,
  );
  return Promise.race([listening, ended]).finally(() => {
    load.child.off("message", heard);
    signal?.removeEventListener("abort", aborted);
  });
}

/** Ends a child that was never told to load. */
export function dropDesignLoad(load: DesignLoad | DesignLoadStopped) {
  if (!(load instanceof DesignLoadStopped) && load.go === null)
    stopDesignLoad(load);
}
