// SPDX-License-Identifier: MIT
/** Studio's start-up design load, in a process of its own
 * (design-load-process.ts), so the server answers while it runs. The
 * checkout is its one argument. It loads as a read's full check does
 * (`loadDesignText`, under the design lock), forwards its waits for that
 * lock as they change, stops waiting when asked (or when its parent goes),
 * reports its outcome with the folders the load read (design-vouch.ts), and
 * ends. */
import "../shared/quiet-warnings.js";
import { walkedFolders } from "../architecture/design-folder.js";
import { onDesignLockWait } from "../architecture/design-lock.js";
import { loadDesignText } from "../architecture/design-sync.js";
import type { DesignLoadMessage } from "./design-load-process.js";

const root = process.argv[2]!;
const stop = new AbortController();
process.on("message", (message) => {
  if (message === "stop") stop.abort();
});
process.on("disconnect", () => stop.abort());
const send = (message: DesignLoadMessage) =>
  new Promise<void>((resolve) => {
    if (!process.connected) return resolve();
    process.send!(message, () => resolve());
  });
onDesignLockWait((phase, by) => void send({ wait: { phase, by } }));
// A stop sent before the listener above was there would be lost: the
// parent sends one only once this is told.
await send({ ready: true });
const folders = new Set<string>();
try {
  const result = await walkedFolders.run(folders, () =>
    loadDesignText(root, undefined, false, stop.signal),
  );
  await send({ result, folders: [...folders] });
} catch (error) {
  await send({ error: error instanceof Error ? error.message : String(error) });
}
process.disconnect();
