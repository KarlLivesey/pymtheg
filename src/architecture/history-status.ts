// SPDX-License-Identifier: MIT
import { planningExists } from "./code-links-store.js";
import { historyPolicy } from "./history-space.js";
import {
  historyHeadroom,
  retainedBytes,
  storedVersion,
} from "./store-accounting.js";
import { storageVersion } from "./store-open.js";
import { closeArchitectureStore, openArchitectureStore } from "./store.js";

/** Inspect the local database as it stands. Loading the shared design folder
 * here could write a revision or upgrade the store just to check its size. */
export async function historyStatus(root: string, readLockWaitMs = 1000) {
  const { soft: softBytes, hard: hardBytes } = historyPolicy(root);
  const store = (await planningExists(root))
    ? await openArchitectureStore(root, {
        readOnly: true,
        readLockWaitMs,
      })
    : null;
  try {
    const diskAvailableBytes = historyHeadroom(
      store?.snapshotSource?.path ?? store?.db.location() ?? root,
    );
    const limits = { softBytes, hardBytes, diskAvailableBytes };
    if (!store)
      return {
        ...limits,
        storageVersion: null,
        upgradePending: false,
        retainedBytes: 0,
        reusableBytes: 0,
      };
    // Hold one read snapshot for the format, retained total and free pages.
    const { db } = store;
    db.exec("BEGIN");
    const version = storedVersion(db, store.storageVersion);
    const free = Number(
      db.prepare("PRAGMA freelist_count").get()!.freelist_count,
    );
    const size = Number(db.prepare("PRAGMA page_size").get()!.page_size);
    return {
      ...limits,
      storageVersion: version,
      upgradePending: version < storageVersion,
      retainedBytes: retainedBytes(db, version),
      reusableBytes: free * size,
    };
  } finally {
    if (store) closeArchitectureStore(store);
  }
}
