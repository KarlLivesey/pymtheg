// SPDX-License-Identifier: MIT
/** Studio's start-up design load in a process of its own
 * (design-load-child.ts): the load's long synchronous stretches (the folder
 * read, the save in one transaction) run there, so Studio's server answers
 * its page and every other request meanwhile. The child takes the same
 * design lock as any load; its waits for it count as this process's
 * (design-lock.ts), so a reader here sees them as it would its own. It
 * returns its memory when it ends. Only an outcome the child finished with
 * is returned: one that failed, stopped or never came is an error, and the
 * reads sharing it check on their own (design-sync.ts `shareReadCheck`). */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DesignLockWaiters } from "../architecture/design-lock.js";
import { countDesignLockWait } from "../architecture/design-lock.js";

type LoadResult = "none" | "current" | "rebuilt" | "written";
export type DesignLoadMessage =
  | { ready: true }
  | { wait: { phase: keyof DesignLockWaiters; by: number } }
  | { result: LoadResult; folders: string[] }
  | { error: string };

/** Loads `root`'s design in a child process; `signal` stops its wait for
 * the design lock. */
export function loadInChild(
  root: string,
  signal: AbortSignal,
): Promise<{ result: LoadResult; folders: readonly string[] }> {
  // Our own script and the checkout as its argument: no shell, nothing
  // the project chooses.
  const child = fork(
    fileURLToPath(new URL("./design-load-child.js", import.meta.url)),
    [root],
    { stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  // Sent once the child listens for it (it says when): one sent before
  // would be lost, and the child would wait for the lock regardless.
  let ready = false,
    stopping = false;
  const stop = () => {
    stopping = true;
    if (ready && child.connected) child.send("stop");
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  // The child's waits as this process's, taken back when it ends.
  const waiting: DesignLockWaiters = { queued: 0, polling: 0 };
  let answer: DesignLoadMessage | undefined;
  child.on("message", (message: DesignLoadMessage) => {
    if ("ready" in message) {
      ready = true;
      if (stopping) stop();
    } else if ("wait" in message) {
      waiting[message.wait.phase] += message.wait.by;
      countDesignLockWait(root, message.wait.phase, message.wait.by);
    } else answer = message;
  });
  return new Promise((resolve, reject) => {
    const ended = (why: string) => {
      signal.removeEventListener("abort", stop);
      for (const phase of ["queued", "polling"] as const)
        if (waiting[phase]) countDesignLockWait(root, phase, -waiting[phase]);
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
  });
}
