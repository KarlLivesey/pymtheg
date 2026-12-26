// SPDX-License-Identifier: MIT
/** Project root, planning store and stored-link access for the code-link commands. */
import { lookAtTouched } from "./design-held-save.js";
import { DesignFileChanged, lookBeforeCommits } from "./design-look.js";
import { lstat, realpath } from "node:fs/promises";
import { sqliteFailure } from "../storage/sqlite-errors.js";
import { errorMessage } from "../shared/error-message.js";
import { findProjectRoot, storagePath } from "../storage/local.js";
import { initializeBeforeWrite } from "../project/workspace.js";
import type { HistoryWriter } from "../storage/recorded-history.js";
import type { FrozenEntity } from "./schema.js";
import {
  planningRecordsReader,
  type PlanningRecords,
} from "./plan-entities.js";
import {
  type ArchitectureStore,
  closeArchitectureStore,
  closeStoreReadWorkers,
  openArchitectureStore,
  storeCodeLinkRowById,
  storeCodeLinkRows,
  storeRecordCodeLinkRows,
} from "./store.js";
import {
  CodeLinkError,
  type CodeLinkOptions,
  type StoredCodeLink,
} from "./code-links-types.js";
import { syncedFirst } from "./code-links-graph.js";
import { withDesignLock } from "./design-lock.js";
import {
  endRequestSnapshot,
  keepRequestSnapshot,
  requestSnapshot,
} from "./request-scope.js";
import { storePrivateConflicts } from "./design-next.js";
import { clearFailedWriteMark, markDesignWrite } from "./design-marks.js";
import { loadDesignTextForRead } from "./design-read.js";
import { loadDesignTextForWrite, saveWrittenDesign } from "./design-write.js";

/** SQLite busy/locked after the store's bounded writer wait → `locked`. */
export function lockError(error: unknown): unknown {
  if (sqliteFailure(error) === "locked")
    return new CodeLinkError(
      "locked",
      `A database stayed locked by another writer beyond the bounded wait; nothing was changed. Retry. (${errorMessage(error)})`,
    );
  return error;
}

export async function projectRoot(input = "."): Promise<string> {
  const path = await realpath(input);
  if (!(await lstat(path)).isDirectory())
    throw new CodeLinkError(
      "invalid-input",
      "Project root must be a directory",
    );
  return findProjectRoot(path);
}

export async function planningExists(root: string) {
  try {
    return (await lstat(storagePath(root, "planning"))).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function withStore<T>(
  root: string,
  write: boolean,
  writer: HistoryWriter | undefined,
  use: (store: ArchitectureStore | null) => Promise<T> | T,
  /** Create the planning store for a write that needs none to exist yet. */
  create = false,
  /** A read whose caller loaded the design folder already (CodeLinkOptions). */
  designLoaded = false,
  /** The request's: a failed write's clean-up (`clearFailedWriteMark`)
   * waits for the write lock no longer than the request does. */
  signal?: AbortSignal,
): Promise<T> {
  // A read inside a request that has read this store already reads it as
  // it did then (request-scope.ts): one request, one snapshot.
  const read = write ? undefined : requestSnapshot(root);
  if (read) return use(read);
  try {
    // A write holds the design lock from its load to its folder write, so
    // no other process sees the folder part way through (design-lock.ts). A
    // write that needs a store and has none writes nothing and needs none.
    if (write && (create || (await planningExists(root))))
      return await withDesignLock(
        root,
        () => storeAccess(root, write, writer, use, create, false, signal),
        signal,
      );
    return await storeAccess(
      root,
      write,
      writer,
      use,
      create,
      designLoaded,
      signal,
    );
  } finally {
    // The request reads its own write.
    if (write) endRequestSnapshot(root);
  }
}

/** `withStore` for a read, with the writer of `input` and its word that
 * the caller loaded the design folder already (`designLoaded`,
 * CodeLinkOptions). */
export function withReadStore<T>(
  root: string,
  input: {
    writer?: HistoryWriter | undefined;
    designLoaded?: boolean | undefined;
  },
  use: (store: ArchitectureStore | null) => Promise<T> | T,
): Promise<T> {
  return withStore(root, false, input.writer, use, false, input.designLoaded);
}

/** `withStore` for a write that reads the code graph: that is brought up to
 * date first (`syncedFirst`), where there is a plan to write to. */
export async function withCodeStore<T, I extends CodeLinkOptions>(
  root: string,
  input: I,
  use: (store: ArchitectureStore | null, input: I) => Promise<T> | T,
): Promise<T> {
  const ready = (await planningExists(root))
    ? await syncedFirst(root, input)
    : input;
  return withWriteStore(root, ready, (store) => use(store, ready));
}

/** `withStore` for a write, with the writer and the request's signal of
 * `input` (CodeLinkOptions). */
export function withWriteStore<T>(
  root: string,
  input: {
    writer?: HistoryWriter | undefined;
    signal?: AbortSignal | undefined;
  },
  use: (store: ArchitectureStore | null) => Promise<T> | T,
): Promise<T> {
  return withStore(root, true, input.writer, use, false, false, input.signal);
}

async function storeAccess<T>(
  root: string,
  write: boolean,
  writer: HistoryWriter | undefined,
  use: (store: ArchitectureStore | null) => Promise<T> | T,
  create: boolean,
  designLoaded = false,
  signal?: AbortSignal,
  /** A second try, after a design file was found changed outside. */
  again = false,
): Promise<T> {
  // The committed design text first: a clone, pull or branch switch is
  // loaded into this checkout's store before the command reads it.
  let folderChecked = false;
  if (write || !designLoaded)
    try {
      if (write)
        folderChecked =
          (await loadDesignTextForWrite(root, writer, undefined, again)) !==
          "vouched";
      else await loadDesignTextForRead(root, writer);
    } catch (error) {
      throw lockError(error);
    }
  // A write that needs existing records or links (add, remove, refresh)
  // cannot succeed without a planning store: it reports that and writes
  // nothing, so a failed first write never initialises the project.
  if (!(create && write) && !(await planningExists(root))) return use(null);
  if (write) await initializeBeforeWrite(root);
  let store: ArchitectureStore;
  try {
    store = await openArchitectureStore(root, {
      readOnly: !write,
      ...(writer ? { writer } : {}),
    });
  } catch (error) {
    throw lockError(error);
  }
  // A request's first read of the store is the one its later reads read
  // (request-scope.ts), whoever makes them: the request holds it and
  // closes it when it ends.
  const held =
    !write && keepRequestSnapshot(root, store, () => closeReadStore(store));
  const lookNoMore = write
    ? lookBeforeCommits(store.db, () => lookAtTouched(store), folderChecked)
    : undefined;
  try {
    if (write) await markDesignWrite(store);
    const result = await use(store);
    if (write) await saveWrittenDesign(store, writer);
    return result;
  } catch (error) {
    // A write refused or stopped part way writes no file: the mark set
    // above is cleared when the store holds nothing the folder lacks.
    // Left, the next command would compare the whole store with the folder.
    if (write) await clearFailedWriteMark(store, signal).catch(() => undefined);
    if (!(error instanceof DesignFileChanged)) throw lockError(error);
    if (error.partly || again)
      throw new CodeLinkError("record-conflict", error.message);
  } finally {
    lookNoMore?.();
    if (!held) closeArchitectureStore(store);
  }
  // Nothing was saved: the whole folder is checked, what changed loaded,
  // and the write made once more on that.
  return storeAccess(root, write, writer, use, create, false, signal, true);
}
/** A read store a request held: its reads in the architecture worker (a
 * later reader of the request may have used it) end before it closes. */
async function closeReadStore(store: ArchitectureStore) {
  await closeStoreReadWorkers(store);
  closeArchitectureStore(store);
}

/**
 * Paths the shared design and a private source both hold
 * (design-local.ts), as a write's reply states them; read after the write,
 * so without loading the folder again.
 */
export function privateConflictsAt(root: string, writer?: HistoryWriter) {
  return withStore(
    root,
    false,
    writer,
    (store) => (store ? storePrivateConflicts(store) : []),
    false,
    true,
  );
}

/** The planning records, looked up and streamed from the rows when they
 * are current (`plan-entities.ts`), never all held at once. */
export function planningRecords(
  store: ArchitectureStore | null,
): PlanningRecords {
  return planningRecordsReader(store);
}

export function selectRecord(
  records: PlanningRecords,
  input: string,
): { ok: true; record: FrozenEntity } | { ok: false; matches: FrozenEntity[] } {
  const value = input.trim();
  const id = value.startsWith("plan:") ? value : "plan:" + value;
  let matches = [
    records.get(id),
    id === value ? undefined : records.get(value),
  ].filter((e): e is FrozenEntity => !!e);
  if (!matches.length) matches = records.byTitle(value);
  return matches.length === 1
    ? { ok: true, record: matches[0]! }
    : { ok: false, matches };
}

const storedLink = (row: {
  id: string;
  body: string;
  removed: boolean;
}): StoredCodeLink => ({
  ...(JSON.parse(row.body) as Omit<StoredCodeLink, "id" | "removed">),
  id: row.id,
  removed: row.removed,
});
export function readLinks(
  store: ArchitectureStore | null,
  includeRemoved = false,
) {
  return (store ? storeCodeLinkRows(store) : [])
    .filter((row) => includeRemoved || !row.removed)
    .map(storedLink);
}
/** A record's (`plan:R1`) active links, read by their keys alone. */
export function recordLinks(store: ArchitectureStore | null, record: string) {
  return store ? storeRecordCodeLinkRows(store, record).map(storedLink) : [];
}
/** One link by its ID, active or removed; undefined when there is none. */
export function linkById(store: ArchitectureStore | null, id: string) {
  const row = store ? storeCodeLinkRowById(store, id) : undefined;
  return row && storedLink(row);
}

export function findLink(
  links: StoredCodeLink[],
  input: string,
): StoredCodeLink {
  const value = input.trim();
  const found = links.filter(
    (l) => l.id === value || (value.length >= 8 && l.id.startsWith(value)),
  );
  if (found.length !== 1)
    throw new CodeLinkError(
      found.length ? "link-ambiguous" : "link-not-found",
      found.length
        ? `Link ID prefix “${value}” matches ${found.length} links; give more characters.`
        : `No active code link “${value}”. List the active links with requirement_links action “list” (pymtheg link list).`,
    );
  return found[0]!;
}
