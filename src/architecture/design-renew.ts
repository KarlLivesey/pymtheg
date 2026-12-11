// SPDX-License-Identifier: MIT
/** Renews the design folder's vouch off the main thread (design-vouch.ts
 * `renewVouchWith`): the folder's check, read-only, runs in a worker
 * thread (design-renew-worker.ts), so reads and saves here go on while it
 * walks. One worker per checkout, started at its first renewal and kept for
 * the next, so a process holds one worker's memory however often it renews;
 * ended when the vouch is withdrawn (its watch stopped, its host closing),
 * and never keeping its process alive. */
import { Worker } from "node:worker_threads";
import { renewVouchWith } from "./design-vouch.js";
import type {
  FolderRead,
  RenewAnswer,
  RenewAsk,
  RenewFound,
} from "./design-renew-worker.js";

interface RenewWorker {
  worker: Worker;
  /** The asks waiting for an answer, by ID (one at a time in practice). */
  waiting: Map<
    number,
    {
      resolve: (found: RenewFound | FolderRead) => void;
      reject: (error: Error) => void;
    }
  >;
  next: number;
  /** The vouch's: the worker ends with it. */
  signal: AbortSignal;
}
const workers = new Map<string, RenewWorker>();

/** Starts the renewal of `root`'s vouch, unless one runs. */
export function renewVouch(root: string): void {
  renewVouchWith(
    root,
    (signal) => askWorker(root, signal) as Promise<RenewFound>,
  );
}

/** Checks `root`'s folder alongside a load, in the vouch's worker (whose
 * signal is `signal`): its digest from what it read, compared with what
 * it read last for this checkout (design-renew-worker.ts `folderAsRead`). */
export const checkAlongside = (
  root: string,
  signal: AbortSignal,
): Promise<FolderRead> => askWorker(root, signal, "check");

/** Lets the vouch's worker drop what its checks alongside a load read. */
export function forgetAlongside(root: string, signal: AbortSignal): void {
  const kept = workers.get(root);
  if (kept?.signal === signal)
    kept.worker.postMessage({
      id: -1,
      root,
      alongside: "forget",
    } satisfies RenewAsk);
}

function askWorker(
  root: string,
  signal: AbortSignal,
  alongside?: RenewAsk["alongside"],
): Promise<RenewFound | FolderRead> {
  if (signal.aborted) return Promise.reject(Error("The vouch was withdrawn"));
  // A worker of another vouch for this checkout (one since withdrawn or
  // replaced) is not this vouch's: it is ended, and one started.
  const kept = workers.get(root);
  if (kept && kept.signal !== signal) {
    workers.delete(root);
    void kept.worker.terminate();
  }
  const renew = kept?.signal === signal ? kept : startWorker(root, signal);
  const id = renew.next++;
  return new Promise((resolve, reject) => {
    renew.waiting.set(id, { resolve, reject });
    renew.worker.postMessage({ id, root, alongside } satisfies RenewAsk);
  });
}

function startWorker(root: string, signal: AbortSignal): RenewWorker {
  // A small young generation: its checks make short-lived garbage per
  // file, which a large one lets pile up (at 100k files, ~50 MiB more peak).
  const worker = new Worker(
    new URL("./design-renew-worker.js", import.meta.url),
    { resourceLimits: { maxYoungGenerationSizeMb: 8 } },
  );
  const renew: RenewWorker = { worker, waiting: new Map(), next: 0, signal };
  workers.set(root, renew);
  const end = (error: Error) => {
    if (workers.get(root) === renew) workers.delete(root);
    for (const { reject } of renew.waiting.values()) reject(error);
    renew.waiting.clear();
  };
  worker.on("message", (answer: RenewAnswer) => {
    const asked = renew.waiting.get(answer.id);
    renew.waiting.delete(answer.id);
    if ("error" in answer) asked?.reject(Error(answer.error));
    else asked?.resolve(answer);
  });
  worker.on("error", (error: unknown) =>
    end(error instanceof Error ? error : Error(String(error))),
  );
  worker.on("exit", () => end(Error("The renewal worker ended")));
  // Only once it is listened to: a listener added later would hold the
  // process open again.
  worker.unref();
  // Withdrawn: the worker is ended, and a check under way with it.
  signal.addEventListener(
    "abort",
    () => {
      end(Error("The vouch was withdrawn"));
      void worker.terminate();
    },
    { once: true },
  );
  return renew;
}
