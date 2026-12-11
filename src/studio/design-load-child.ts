// SPDX-License-Identifier: MIT
/** Studio's start-up design load, in a process of its own
 * (design-load-process.ts), so the server answers while it runs. Told a
 * checkout ("go"), it loads it as a read's full check does
 * (`loadDesignText`, under the design lock), forwards its waits for that
 * lock as they change, stops waiting when told "stop" (or when its parent
 * goes), tells what it read of the folder before it writes the store,
 * reports its outcome with the folders the load read (design-vouch.ts),
 * and ends. Told "stop" first, it ends without loading. */
import "../shared/quiet-warnings.js";
import {
  stateDigest,
  stateStats,
  walkedFolders,
} from "../architecture/design-folder.js";
import { onDesignLockWait } from "../architecture/design-lock.js";
import {
  loadDesignText,
  onDesignFolderRead,
  useLoadPageCache,
} from "../architecture/design-sync.js";
import type { DesignLoadMessage } from "./design-load-process.js";

// This process ends with its load: its connection may keep a larger page
// cache, whose memory goes back when the process does. 8 MiB: at 100k
// records most of a larger cache's speed-up for a fraction of its memory.
useLoadPageCache(8192);
const stop = new AbortController();
const told = new Promise<string | null>((resolve) => {
  process.on("message", (message: unknown) => {
    if (message === "stop") {
      stop.abort();
      resolve(null);
    } else if (
      typeof message === "object" &&
      message !== null &&
      typeof (message as { go?: unknown }).go === "string"
    )
      resolve((message as { go: string }).go);
  });
  process.on("disconnect", () => {
    stop.abort();
    resolve(null);
  });
});
const send = (message: DesignLoadMessage) =>
  new Promise<void>((resolve) => {
    if (!process.connected) return resolve();
    process.send!(message, () => resolve());
  });
// What is told before the listener above was there would be lost: the
// parent tells only once this is sent.
await send({ ready: true });
const root = await told;
if (root !== null) {
  onDesignLockWait((phase, by) => void send({ wait: { phase, by } }));
  // What it read, told before the long write that follows, so the parent
  // can check the folder against it meanwhile (design-vouch.ts). Not told
  // when a file was modified as it was read: its stat key proves nothing.
  onDesignFolderRead((state, readAt) => {
    const stats = stateStats(state, readAt);
    if (stats !== null)
      void send({ read: { digest: stateDigest(state), stats } });
  });
  const folders = new Set<string>();
  try {
    const result = await walkedFolders.run(folders, () =>
      loadDesignText(root, undefined, false, stop.signal),
    );
    await send({ result, folders: [...folders] });
  } catch (error) {
    // Stopped, it says nothing: its parent asked for the stop.
    if (!stop.signal.aborted)
      await send({
        error: error instanceof Error ? error.message : String(error),
      });
  }
}
if (process.connected) process.disconnect();
