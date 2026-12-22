// SPDX-License-Identifier: MIT
// The context files (manifests, lockfiles, configurations) an index read,
// kept as the store in use keeps them, so its reads and writes serve both.
import { contextWrites } from "../store-files.js";
import type { ContextFile } from "../types.js";
import { write, type NumberedStore } from "./store.js";

/** Makes the stored context files these, writing those that differ. */
export function writeContexts(
  store: NumberedStore,
  files: readonly ContextFile[],
): void {
  write(store, () => {
    contextWrites(store.db, files)?.();
    return files.length;
  });
}
