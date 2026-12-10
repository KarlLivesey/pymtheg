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
import { countDesignLockWait } from "../architecture/design-lock.js";

type LoadResult = "none" | "current" | "rebuilt" | "written";
type Loaded = { result: LoadResult; folders: readonly string[] };
export type DesignLoadMessage =
  | { ready: true }
  | { wait: { phase: keyof DesignLockWaiters; by: number } }
  | { result: LoadResult; folders: string[] }
  | { error: string };

/** What a child is told: the checkout to load, or to stop. */
type Told = { go: string } | "stop";

/** A started child: told what to load, or to stop. */
export interface DesignLoad {
  child: ChildProcess;
  /** The child listens for what it is told (it says when): one told
   * before is sent then, since a message sent earlier would be lost. */
  ready: boolean;
  told: Told | null;
  /** The checkout told; its lock waits are counted against it. */
  root: string | null;
  /** Its outcome: rejects unless it finished the load. */
  ended: Promise<Loaded>;
}

/** The child's Node options: this process's own, as `fork` gives by
 * default. */
const childExecArgv = (): string[] => [...process.execArgv];

/** Starts the child; it waits to be told what to load. */
export function forkDesignLoad(): DesignLoad {
  // Our own script, with nothing the project chooses: no shell, no
  // arguments; the checkout comes later, from this process.
  const child = fork(
    fileURLToPath(new URL("./design-load-child.js", import.meta.url)),
    [],
    {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      execArgv: childExecArgv(),
    },
  );
  // The child's waits as this process's, taken back when it ends.
  const waiting: DesignLockWaiters = { queued: 0, polling: 0 };
  let answer: DesignLoadMessage | undefined;
  const load: DesignLoad = {
    child,
    ready: false,
    told: null,
    root: null,
    ended: new Promise((resolve, reject) => {
      const ended = (why: string) => {
        for (const phase of ["queued", "polling"] as const)
          if (waiting[phase])
            countDesignLockWait(load.root!, phase, -waiting[phase]);
        if (answer && "result" in answer)
          resolve({ result: answer.result, folders: answer.folders });
        else
          reject(
            Error(
              answer && "error" in answer
                ? answer.error
                : `The design load stopped before it ended (${why})`,
            ),
          );
      };
      child.once("exit", (code, signalName) =>
        ended(signalName ?? `exit ${code}`),
      );
      child.once("error", (error) => {
        child.removeAllListeners("exit");
        ended(error.message);
      });
    }),
  };
  // A load never run (Studio's start failed) ends unread.
  load.ended.catch(() => undefined);
  child.on("message", (message: DesignLoadMessage) => {
    if ("ready" in message) {
      load.ready = true;
      send(load);
    } else if ("wait" in message) {
      waiting[message.wait.phase] += message.wait.by;
      countDesignLockWait(load.root!, message.wait.phase, message.wait.by);
    } else answer = message;
  });
  return load;
}

function tell(load: DesignLoad, what: Told) {
  if (load.told === "stop") return;
  load.told = what;
  send(load);
}

/** Sends the child what it was last told, once it listens: a "go" and a
 * "stop" told before then send the "stop" alone. */
function send(load: DesignLoad) {
  if (load.ready && load.told && load.child.connected)
    load.child.send(load.told);
}

/** Tells the child to load `root`; `signal` stops its wait for the design
 * lock. A child is told once. */
export function runDesignLoad(
  load: DesignLoad,
  root: string,
  signal: AbortSignal,
): Promise<Loaded> {
  if (load.told) throw Error("A design load child is told once");
  load.root = root;
  const stop = () => tell(load, "stop");
  if (signal.aborted) stop();
  else {
    signal.addEventListener("abort", stop, { once: true });
    void load.ended
      .catch(() => undefined)
      .finally(() => signal.removeEventListener("abort", stop));
    tell(load, { go: root });
  }
  return load.ended;
}

/** Ends a child that was never told to load: it goes once its parent
 * does, so this process is not kept waiting for it. */
export function dropDesignLoad(load: DesignLoad) {
  if (load.told) return;
  load.told = "stop";
  if (load.child.connected) load.child.disconnect();
}
