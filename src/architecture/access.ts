// SPDX-License-Identifier: MIT
// One caller's handles on the planning store (a command, an MCP server,
// Studio): the writer, a read-only reader that is reopened when another
// process changes the snapshot, and the imports or saves, queued to run one at
// a time, which `close` aborts and awaits.
import { existsSync } from "node:fs";
import {
  type ArchitectureStore,
  closeArchitectureStore,
  closeStoreReadWorkers,
  openArchitectureStore,
  storeActiveRevisionId,
  storeSnapshotChanged,
} from "./store.js";
import { withDesignLock } from "./design-lock.js";
import { lookAtTouched } from "./design-held-save.js";
import { DesignFileChanged, lookBeforeCommits } from "./design-look.js";
import {
  endRequestSnapshot,
  keepRequestSnapshot,
  requestScope,
  requestSnapshot,
  withRequestScope,
} from "./request-scope.js";
import { clearFailedWriteMark, markDesignWrite } from "./design-marks.js";
import { loadDesignTextForRead } from "./design-read.js";
import { authorHere } from "./recorded-author.js";
import { loadDesignTextForWrite, saveWrittenDesign } from "./design-write.js";
import { initializeBeforeWrite } from "../project/workspace.js";
import type { TrustAnswer } from "../shared/config.js";
import { storagePath } from "../storage/local.js";
import { fileStatKey } from "../graph/store-connection.js";
import { RequestError } from "../shared/request-error.js";
import type { FrozenIndex } from "./schema.js";

/** What architecture access borrows from its owner. */
export interface ArchitectureAccessHost {
  isClosed(): boolean;
  /** Whether the first write initialises the project, and its trust answer. */
  firstWrite(): { initialize: boolean; answer: TrustAnswer | undefined };
}
export interface ArchitectureAccess {
  architectureStore: Promise<ArchitectureStore> | null;
  architectureReader: Promise<ArchitectureStore> | null;
  /** The planning file's state by stat (`fileStatKey`) when the reader
   * began to open: a file replaced or changed since is read again. */
  readerFile: string | undefined;
  /** Ends the running write's look at its files before each commit
   * (design-look.ts). */
  lookNoMore?: (() => void) | undefined;
  /** The running write began with a check of the whole folder. */
  folderChecked?: boolean;
  /** The writes running or queued; one runs at a time (the design lock). */
  architectureJobs: Set<{
    abort: AbortController;
    done: Promise<unknown>;
  }>;
  readonly root: string;
  readonly host: ArchitectureAccessHost;
  /** Indexes by checkpoint ID, shared by the reader and the writer. */
  readonly indexCache: Map<string, FrozenIndex>;
  /** How many requests hold each reader (`withReaderLeases`). */
  readonly readerUsers: Map<ArchitectureStore, number>;
  /** Readers a refresh replaced while requests still held them: each is
   * closed when the last of those requests ends. */
  readonly retiredReaders: Set<ArchitectureStore>;
}
export function createArchitectureAccess(
  root: string,
  host: ArchitectureAccessHost,
): ArchitectureAccess {
  return {
    architectureStore: null,
    architectureReader: null,
    readerFile: undefined,
    architectureJobs: new Set(),
    root,
    host,
    indexCache: new Map(),
    readerUsers: new Map(),
    retiredReaders: new Set(),
  };
}

/**
 * Runs one request (a Studio route, an MCP tool call) holding every reader it
 * opens until it ends: a refresh that replaces a held reader leaves it open
 * until then, so a request that started with a reader never reads a closed
 * one across an await. The request reads every planning read through the
 * first reader it opened (request-scope.ts) until it writes. Within a
 * running request, runs `run` as part of it; work a request started and
 * left running (an announcement after its answer) holds its readers in a
 * request of its own. `signal` ends its reads' waits for the design lock.
 */
export function withReaderLeases<T>(
  run: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  return withRequestScope(run, signal);
}
/** Holds `reader` for the running request; outside one, or after it has
 * ended (nothing would release it), nothing is held. */
function lease(access: ArchitectureAccess, reader: ArchitectureStore) {
  const scope = requestScope();
  if (!scope || scope.held.has(reader)) return;
  scope.held.set(reader, () => release(access, reader));
  access.readerUsers.set(reader, (access.readerUsers.get(reader) ?? 0) + 1);
}
async function release(access: ArchitectureAccess, reader: ArchitectureStore) {
  const users = (access.readerUsers.get(reader) ?? 1) - 1;
  if (users > 0) {
    access.readerUsers.set(reader, users);
    return;
  }
  access.readerUsers.delete(reader);
  if (access.retiredReaders.delete(reader)) await closeReader(reader);
}
/** A reader a refresh replaced: closed now, or when its last request ends. */
async function retire(access: ArchitectureAccess, reader: ArchitectureStore) {
  if (access.readerUsers.has(reader)) access.retiredReaders.add(reader);
  else await closeReader(reader);
}
async function closeReader(reader: ArchitectureStore) {
  await closeStoreReadWorkers(reader);
  closeArchitectureStore(reader);
}
/**
 * Runs one architecture import or save. A write that arrives while another
 * runs (a second tab, a quick second save) waits for it on the design lock
 * and then runs on the version it left: a save of another record lands on
 * top of it, and a save of the same record is refused as a conflict by the
 * save itself.
 */
export async function write<T>(
  access: ArchitectureAccess,
  signal: AbortSignal,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (access.host.isClosed()) throw new RequestError(503, "Studio is closing");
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
      access.folderChecked =
        (await loadDesignTextForWrite(access.root)) !== "vouched";
      // The write reads the store as it now is, and so does the request
      // after it.
      endRequestSnapshot(access.root);
      const attempt = async () => {
        try {
          return await operation(abort.signal);
        } finally {
          access.lookNoMore?.();
          access.lookNoMore = undefined;
        }
      };
      let result: T;
      try {
        try {
          result = await attempt();
        } catch (error) {
          if (!(error instanceof DesignFileChanged) || error.partly)
            throw error;
          // Nothing was saved: the whole folder is checked, what changed
          // loaded, and the write made once more on that.
          await clearFailedWriteMark(
            (await access.architectureStore)!,
            abort.signal,
          );
          await loadDesignTextForWrite(access.root, undefined, undefined, true);
          access.folderChecked = true;
          endRequestSnapshot(access.root);
          result = await attempt();
        }
      } catch (error) {
        // A write refused or stopped part way writes no file: the mark
        // `open` set is cleared when the store holds nothing the folder
        // lacks, under the request's signal; a cancelled one does nothing.
        if (!abort.signal.aborted && access.architectureStore)
          await clearFailedWriteMark(
            await access.architectureStore,
            abort.signal,
          ).catch(() => undefined);
        throw error;
      }
      if (access.architectureStore)
        await saveWrittenDesign(await access.architectureStore);
      return result;
    },
    abort.signal,
  ).catch((error: unknown) => {
    // Cancelled while it waited for the design lock: reported as a
    // cancelled write, as the write itself reports one.
    if (abort.signal.aborted && (error as Error)?.name === "AbortError")
      throw new RequestError(409, "Architecture write cancelled");
    throw error;
  });
  const job = { abort, done };
  access.architectureJobs.add(job);
  try {
    return await done;
  } finally {
    signal.removeEventListener("abort", cancel);
    access.architectureJobs.delete(job);
    endRequestSnapshot(access.root);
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
  if (access.host.isClosed()) throw new RequestError(503, "Studio is closing");
  if (create) {
    endRequestSnapshot(access.root);
    const firstWrite = access.host.firstWrite();
    if (!access.architectureStore && firstWrite.initialize)
      await initializeBeforeWrite(access.root, firstWrite.answer);
    const store = await (access.architectureStore ??= forgetOnFailure(
      openArchitectureStore(access.root, { indexCache: access.indexCache }),
      () => (access.architectureStore = null),
    ));
    if (designWrite) {
      // Studio keeps its store open: Git's name can be another by now.
      store.recorded!.writer.origin.author = await authorHere(access.root);
      access.lookNoMore ??= lookBeforeCommits(
        store.db,
        () => lookAtTouched(store),
        access.folderChecked ?? false,
      );
      await markDesignWrite(store);
    }
    return store;
  }
  const read = requestSnapshot(access.root);
  if (read) return read;
  if (access.architectureStore) return access.architectureStore;
  // A checkout first opened here (a clone) loads its committed design, by
  // the check a read makes: it shares one running already (Studio's
  // start-up load, the request's own) or takes the watch's word.
  if (!access.architectureReader) await loadDesignTextForRead(access.root);
  return openReader(access);
}

/** The reader (the writer while one is open), opened without loading the
 * design folder: for a read of a named revision, which no edit of the
 * folder changes and which a folder that does not load must not refuse.
 * Null before any architecture exists. Within a request, the reader it
 * read first, until it writes (request-scope.ts). */
export async function openReader(
  access: ArchitectureAccess,
): Promise<ArchitectureStore | null> {
  for (;;) {
    if (access.host.isClosed())
      throw new RequestError(503, "Studio is closing");
    const read = requestSnapshot(access.root);
    if (read) return read;
    if (access.architectureStore) return access.architectureStore;
    const planning = storagePath(access.root, "planning");
    if (!existsSync(planning)) return null;
    const opening = access.architectureReader;
    if (opening) {
      const reader = await opening;
      // Replaced once, by the first request to see the change: a copy's
      // source changed, or the file read in place replaced (a restore
      // renamed over it) or changed.
      if (
        access.architectureReader === opening &&
        ((await storeSnapshotChanged(reader)) ||
          fileStatKey(planning) !== access.readerFile) &&
        access.architectureReader === opening
      ) {
        access.architectureReader = null;
        await retire(access, reader);
      }
    }
    if (!access.architectureReader) {
      // Taken before the open: a change made while opening shows next time.
      access.readerFile = fileStatKey(planning);
      access.architectureReader = forgetOnFailure(
        openArchitectureStore(access.root, {
          readOnly: true,
          indexCache: access.indexCache,
        }),
        () => (access.architectureReader = null),
      );
    }
    const reader = await access.architectureReader;
    // Replaced and closed by another request before this one held it.
    if (reader.closed) continue;
    lease(access, reader);
    keepRequestSnapshot(access.root, reader);
    return reader;
  }
}
/** A failed open (invalid project files, say) is not kept: the next request
 * opens again, so a repaired project needs no restart. */
function forgetOnFailure<T>(opening: Promise<T>, forget: () => void) {
  opening.catch(forget);
  return opening;
}

/** Aborts and awaits the running and queued writes, then closes the reader
 * and writer. */
export async function close(access: ArchitectureAccess): Promise<void> {
  const jobs = [...access.architectureJobs];
  for (const job of jobs) job.abort.abort();
  await Promise.all(jobs.map((job) => job.done.catch(() => {})));
  for (const opening of [access.architectureReader, access.architectureStore]) {
    // A store that failed to open has nothing to close.
    const store = await opening?.catch(() => null);
    if (!store) continue;
    await closeReader(store);
  }
  for (const reader of access.retiredReaders) await closeReader(reader);
  access.retiredReaders.clear();
}

/** The active revision's ID, or null before any architecture exists. */
export async function architectureHead(access: ArchitectureAccess) {
  const store = await open(access);
  return store ? storeActiveRevisionId(store) : null;
}

/** Runs `run` with the access its caller holds or, without one, with access
 * to the project at `root` that ends with it. A project without a planning
 * store is initialised only by a first write that `firstWrite` lets do so,
 * with its trust answer. */
export async function withArchitectureAccess<T>(
  root: string,
  held: ArchitectureAccess | undefined,
  run: (access: ArchitectureAccess) => Promise<T>,
  firstWrite: ReturnType<ArchitectureAccessHost["firstWrite"]> = {
    initialize: false,
    answer: undefined,
  },
): Promise<T> {
  if (held) return run(held);
  const own = createArchitectureAccess(root, {
    isClosed: () => false,
    firstWrite: () => firstWrite,
  });
  try {
    return await run(own);
  } finally {
    await close(own);
  }
}
