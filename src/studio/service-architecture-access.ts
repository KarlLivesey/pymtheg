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
import { initializeBeforeWrite } from "../project/workspace.js";
import type { ProjectTrust } from "../shared/config.js";
import { storagePath } from "../storage/local.js";
import { StudioError } from "./errors.js";

/** What architecture access borrows from the Studio service that owns it. */
export interface ArchitectureAccessHost {
  isClosed(): boolean;
  /** Whether the first write initialises the project, and its trust answer. */
  firstWrite(): { initialize: boolean; trust: ProjectTrust | undefined };
}

export class ArchitectureAccess {
  private architectureStore: Promise<ArchitectureStore> | null = null;
  private architectureReader: Promise<ArchitectureStore> | null = null;
  private architectureJob: {
    abort: AbortController;
    done: Promise<unknown>;
  } | null = null;
  constructor(
    private readonly root: string,
    private readonly host: ArchitectureAccessHost,
  ) {}
  /** Runs one architecture import or save; a second concurrent one is refused. */
  async write<T>(
    signal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.host.isClosed()) throw new StudioError(503, "Studio is closing");
    if (this.architectureJob)
      throw new StudioError(
        409,
        "An architecture import or save is already running",
      );
    const abort = new AbortController(),
      cancel = () => abort.abort();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    const done = operation(abort.signal);
    this.architectureJob = { abort, done };
    try {
      return await done;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (this.architectureJob?.done === done) this.architectureJob = null;
    }
  }
  /** The writer when `create` is set; otherwise a reader, or null before any architecture exists. */
  async open(create = false) {
    if (this.host.isClosed()) throw new StudioError(503, "Studio is closing");
    if (create) {
      const firstWrite = this.host.firstWrite();
      if (!this.architectureStore && firstWrite.initialize)
        await initializeBeforeWrite(this.root, firstWrite.trust);
      return (this.architectureStore ??= openArchitectureStore(this.root));
    }
    if (this.architectureStore) return this.architectureStore;
    if (!existsSync(storagePath(this.root, "planning"))) return null;
    if (this.architectureReader) {
      const reader = await this.architectureReader;
      if (await storeSnapshotChanged(reader)) {
        await closeStoreReadWorkers(reader);
        closeArchitectureStore(reader);
        this.architectureReader = null;
      }
    }
    return (this.architectureReader ??= openArchitectureStore(this.root, {
      readOnly: true,
    }));
  }
  /** Aborts and awaits the running write, then closes the reader and writer. */
  async close(): Promise<void> {
    if (this.architectureJob) {
      this.architectureJob.abort.abort();
      await this.architectureJob.done.catch(() => {});
    }
    if (this.architectureReader) {
      const reader = await this.architectureReader;
      await closeStoreReadWorkers(reader);
      closeArchitectureStore(reader);
    }
    if (this.architectureStore) {
      const writer = await this.architectureStore;
      await closeStoreReadWorkers(writer);
      closeArchitectureStore(writer);
    }
  }
}
