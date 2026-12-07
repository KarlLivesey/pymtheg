// SPDX-License-Identifier: MIT
// Studio's architecture store handles: the writer, a read-only reader that is
// reopened when another process changes the snapshot, and the one import or
// save that may run at a time, which closing Studio aborts and awaits.
import { existsSync } from "node:fs";
import {
  type ArchitectureStore,
  closeArchitectureStore,
  closeStoreReadWorkers,
  openArchitectureStore,
  storeSnapshotChanged,
} from "../architecture/store.js";
import { withDesignLock } from "../architecture/design-lock.js";
import {
  loadDesignText,
  markDesignWrite,
  saveDesignText,
} from "../architecture/design-sync.js";
import { initializeBeforeWrite } from "../project/workspace.js";
import type { ProjectTrust } from "../shared/config.js";
import { storagePath } from "../storage/local.js";
import { StudioError } from "./errors.js";
import type { ArchitectureIndex } from "../architecture/schema.js";

/** What architecture access borrows from the Studio service that owns it. */
export interface ArchitectureAccessHost {
  isClosed(): boolean;
  /** Whether the first write initialises the project, and its trust answer. */
  firstWrite(): { initialize: boolean; trust: ProjectTrust | undefined };
}
export interface ArchitectureAccess {
  architectureStore: Promise<ArchitectureStore> | null;
  architectureReader: Promise<ArchitectureStore> | null;
  architectureJob: {
    abort: AbortController;
    done: Promise<unknown>;
  } | null;
  readonly root: string;
  readonly host: ArchitectureAccessHost;
  /** Indexes by checkpoint ID, shared by the reader and the writer. */
  readonly indexCache: Map<string, ArchitectureIndex>;
}
export function createArchitectureAccess(
  root: string,
  host: ArchitectureAccessHost,
): ArchitectureAccess {
  return {
    architectureStore: null,
    architectureReader: null,
    architectureJob: null,
    root,
    host,
    indexCache: new Map(),
  };
}
/** Runs one architecture import or save; a second concurrent one is refused. */
export async function write<T>(
  access: ArchitectureAccess,
  signal: AbortSignal,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (access.host.isClosed()) throw new StudioError(503, "Studio is closing");
  if (access.architectureJob)
    throw new StudioError(
      409,
      "An architecture import or save is already running",
    );
  const abort = new AbortController(),
    cancel = () => abort.abort();
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  // The store first takes in a changed design folder (pull, branch
  // switch); the folder then follows the write before it is answered, all
  // under the design lock (design-lock.ts).
  const done = withDesignLock(
    access.root,
    async () => {
      await loadDesignText(access.root);
      const result = await operation(abort.signal);
      if (access.architectureStore)
        await saveDesignText(await access.architectureStore);
      return result;
    },
    abort.signal,
  ).catch((error: unknown) => {
    // Cancelled while it waited for the design lock: reported as a
    // cancelled write, as the write itself reports one.
    if (abort.signal.aborted && (error as Error)?.name === "AbortError")
      throw new StudioError(409, "Architecture write cancelled");
    throw error;
  });
  access.architectureJob = { abort, done };
  try {
    return await done;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (access.architectureJob?.done === done) access.architectureJob = null;
  }
}

/** The writer when `create` is set; otherwise a reader, or null before any
 * architecture exists. The writer is marked as starting a design write
 * unless `designWrite` is false: a write that never changes the design text
 * (a draft) and so never writes the folder, which is what clears the mark. */
export async function open(
  access: ArchitectureAccess,
  create = false,
  designWrite = true,
) {
  if (access.host.isClosed()) throw new StudioError(503, "Studio is closing");
  if (create) {
    const firstWrite = access.host.firstWrite();
    if (!access.architectureStore && firstWrite.initialize)
      await initializeBeforeWrite(access.root, firstWrite.trust);
    const store = await (access.architectureStore ??= forgetOnFailure(
      openArchitectureStore(access.root, { indexCache: access.indexCache }),
      () => (access.architectureStore = null),
    ));
    if (designWrite) await markDesignWrite(store);
    return store;
  }
  if (access.architectureStore) return access.architectureStore;
  // A checkout first opened here (a clone) loads its committed design.
  if (!access.architectureReader) await loadDesignText(access.root);
  if (!existsSync(storagePath(access.root, "planning"))) return null;
  if (access.architectureReader) {
    const reader = await access.architectureReader;
    if (await storeSnapshotChanged(reader)) {
      await closeStoreReadWorkers(reader);
      closeArchitectureStore(reader);
      access.architectureReader = null;
    }
  }
  return (access.architectureReader ??= forgetOnFailure(
    openArchitectureStore(access.root, {
      readOnly: true,
      indexCache: access.indexCache,
    }),
    () => (access.architectureReader = null),
  ));
}
/** A failed open (invalid project files, say) is not kept: the next request
 * opens again, so a repaired project needs no restart. */
function forgetOnFailure<T>(opening: Promise<T>, forget: () => void) {
  opening.catch(forget);
  return opening;
}

/** Aborts and awaits the running write, then closes the reader and writer. */
export async function close(access: ArchitectureAccess): Promise<void> {
  if (access.architectureJob) {
    access.architectureJob.abort.abort();
    await access.architectureJob.done.catch(() => {});
  }
  for (const opening of [access.architectureReader, access.architectureStore]) {
    // A store that failed to open has nothing to close.
    const store = await opening?.catch(() => null);
    if (!store) continue;
    await closeStoreReadWorkers(store);
    closeArchitectureStore(store);
  }
}
