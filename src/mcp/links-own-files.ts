// SPDX-License-Identifier: MIT
/**
 * A links worker's design saves, registered with the server's watch.
 *
 * The server watches the design folder and its vouch spares reads a full
 * check while the folder is as a check found it (design-vouch.ts). A link
 * write saves in the worker, which holds no watch: without this, the
 * server's watch would take that save's files for an edit made elsewhere
 * and the next read would check the whole folder again. So the worker asks
 * the server to register each save's files (`savingOwnFiles`) before it
 * writes them, and tells it how the save ended, waiting each time for the
 * server's answer: the registration holds before the first file is
 * written, and ends while the worker still holds the design lock, as an
 * in-process save's does.
 */
import { relayOwnFiles, savingOwnFiles } from "../architecture/design-vouch.js";

/** What the worker posts: a save starting, or how it ended. */
export type OwnFilesMessage =
  | {
      kind: "own-files";
      start: { root: string; writes: ReadonlyMap<string, string | null> };
    }
  | { kind: "own-files"; end: { from: string; to: string } | null };

/** The server's answers, in the shared slot (0 while a question waits). */
const registered = 1,
  notRegistered = 2,
  ended = 3;

/** Worker side: this thread's saves register their files through `post`,
 * each question waiting on `ack` for the server's answer. A server that
 * never answers leaves the save waiting, as a lock wait does: the server
 * ends a job by terminating the worker. */
export function relayToServer(
  post: (message: OwnFilesMessage) => void,
  ack: SharedArrayBuffer,
): void {
  const slot = new Int32Array(ack);
  const ask = (message: OwnFilesMessage) => {
    Atomics.store(slot, 0, 0);
    post(message);
    Atomics.wait(slot, 0, 0);
    return Atomics.load(slot, 0);
  };
  relayOwnFiles((root, writes) =>
    ask({ kind: "own-files", start: { root, writes } }) === registered
      ? (saved) => void ask({ kind: "own-files", end: saved })
      : null,
  );
}

/** Server side, one per worker: the save it has under way, if any. */
export interface OwnFilesHost {
  slot: Int32Array;
  end: ((saved: { from: string; to: string } | null) => void) | null;
  /** The worker has exited: nothing it posted since is registered. */
  exited: boolean;
}

export const ownFilesHost = (ack: SharedArrayBuffer): OwnFilesHost => ({
  slot: new Int32Array(ack),
  end: null,
  exited: false,
});

/** Answers the worker's question. */
export function hostOwnFiles(host: OwnFilesHost, message: OwnFilesMessage) {
  if (host.exited) return;
  if ("start" in message) {
    host.end = savingOwnFiles(message.start.root, message.start.writes);
    answer(host, host.end ? registered : notRegistered);
    return;
  }
  const end = host.end;
  host.end = null;
  end?.(message.end);
  answer(host, ended);
}

/** The worker exited (ended by the server, or failed) with a save under
 * way: it registers nothing, and the notices held for it are counted, as
 * when an in-process save stops. */
export function ownFilesWorkerExited(host: OwnFilesHost) {
  host.exited = true;
  const end = host.end;
  host.end = null;
  end?.(null);
}

function answer(host: OwnFilesHost, value: number) {
  Atomics.store(host.slot, 0, value);
  Atomics.notify(host.slot, 0);
}
