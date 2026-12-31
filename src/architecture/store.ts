// SPDX-License-Identifier: MIT
/** The planning database: checkpoints of architecture documents, their
 * branch acknowledgements, the recovery draft and code links, with a
 * recorded change for every shared write. The work is done by plain
 * functions in the `store-*` modules; the store record holds the open
 * database, its read-only flag, the index cache and the background index
 * readers, and the functions here take it as their first argument. */
import { codeLinkMark, markCodeLinkChanges } from "./code-link-changes.js";
import { enforceHistorySpace } from "./history-space.js";
import { withWriteLock } from "../storage/write-lock.js";
import {
  branchCounts,
  branchesAmong,
  branchOf,
  branchPage,
  childCount,
  listRevisions,
  revisionPage,
  revisionsById,
  type BranchState,
} from "./store-revisions.js";
import {
  adoptDigestForm,
  createRecordedHistory,
  digestFormCurrent,
  exportRecordedHistory,
  holdsRecordsOf,
  type RecordedHistory,
  type HistoryWriter,
} from "../storage/recorded-history.js";
import { localHistoryWriter } from "../storage/writer.js";
import { authorHere, dropLoginName } from "./recorded-author.js";
import { checkProjectFiles } from "../project/workspace.js";
import { openDatabase } from "../storage/local.js";
import { rmSync } from "node:fs";
import { chmod } from "node:fs/promises";
import type { DatabaseSync as Database } from "node:sqlite";
import {
  documentSetHash,
  validateHistory,
  type historySchema,
} from "./history.js";
import { indexInWorker } from "./runner.js";
import { prepareSave, type PreparedSave } from "./prepared-save.js";
import { indexView, type ArchitectureView } from "./view.js";
import { overlayView } from "./overlay-view.js";
import type { RecordSide } from "./record-changes.js";
import {
  newIndexCache,
  settleIndexCache,
  type IndexCache,
} from "./index-cache.js";
import {
  mergeNative,
  nativeRecordsOfDocuments,
  type NativeRecords,
} from "./native-records.js";
import { nativeRecordsOfRows, stateOf, whileCurrent } from "./native-rows.js";
import { ArchitectureConflict, nativeDocumentsOf } from "./import-merge.js";
export { nativeDocumentsOf };
import { fileIdentity } from "../shared/file-identity.js";
import { hash } from "../shared/identity.js";
import {
  architectureIndexVersion,
  indexArchitecture,
  indexResident,
  indexSchema,
  type ArchitectureDocument,
  type ArchitectureIndex,
  type FrozenIndex,
} from "./model.js";
import {
  contentStorage,
  keepRetainedBytes,
  keptRetainedBytes,
  retainedBytes,
  snapshotId,
  storageStats,
  storedVersion,
} from "./store-accounting.js";
import {
  indexRecord,
  copyIndex,
  keepIndex,
  checkDocumentsUtf8,
  findDocument,
  readDocument,
  snapshotIdentityWarning,
  saveCheckpoint,
  savePreparedCheckpoint,
  documentBeginnings,
  searchPage,
  type CheckpointOptions,
} from "./store-content.js";
import { commitValidatedHistory, exportHistory } from "./store-history.js";
import { blobText, chunkedStorage } from "./store-blobs.js";
import { documentHash, storedDocument } from "./stored-document.js";
import { sharedDesign } from "./design-local.js";
import {
  factsRule,
  hasPlanFacts,
  planFactsCurrent,
  planRowIndexesCurrent,
  planRowsFresh,
  refreshPlanRows,
} from "./plan-rows.js";
import {
  checkStoreProject,
  migrateSchema,
  prepareJournal,
  recordStoreProject,
  prepareStorageFile,
  snapshotChanged,
  storedVersionOnOpen,
  type SnapshotSource,
} from "./store-open.js";
import {
  activeRevisionId,
  codeLinkRowById,
  codeLinkRows,
  adoptDraft,
  otherDraft,
  claimDraft,
  draftWriter,
  readDraft,
  recordCodeLinkRows,
  saveDraft,
  sharedDraftKey,
  type DraftWriter,
  writeCodeLink,
  writeCodeLinks,
} from "./store-records.js";
import {
  reviewBranch,
  reviewHistory,
  withdrawBranchReview,
  withdrawalHistory,
} from "./store-reviews.js";

export { readArchitectureFolder } from "./store-folder.js";

/** Stored index JSON: a full index at the current version, or a rebuild marker. */
type StoredIndexRecord = { indexVersion?: number; contentHash?: string };

export interface ArchitectureStore {
  readonly db: Database;
  readonly readOnly: boolean;
  readonly snapshotDirectory?: string;
  readonly snapshotSource?: SnapshotSource;
  readonly storageVersion: number;
  recorded?: RecordedHistory;
  /** Only the disposable copy used for a capacity preview. */
  measureCapacity?: true;
  prepareMeasurement?: CheckpointOptions["prepareMeasurement"];
  projectRoot: string;
  closed: boolean;
  readonly readAbort: AbortController;
  readonly readTasks: Set<Promise<FrozenIndex | null>>;
  readonly cache: Map<string, FrozenIndex>;
  /** Views of the active revision with its native records read from the
   * rows (`readStoreView`), by checkpoint. */
  readonly views: Map<string, RecordSide>;
  /** Per-document index results of the documents other than the native
   * plan's (`indexResident`), kept between this thread's builds. */
  readonly residentCache: IndexCache;
  /** The revision whose stored texts were last checked in full, and the
   * database state (`stateOf`) they were checked in. */
  textsChecked?: { id: string; state: string };
  /** The database file it opened (`fileIdentity`), or null when the file
   * was replaced while it was opened. */
  opened?: string | null;
}
function createStore(
  db: Database,
  readOnly = false,
  snapshotDirectory?: string,
  snapshotSource?: SnapshotSource,
  storageVersion = 7,
  cache: Map<string, FrozenIndex> = new Map(),
): ArchitectureStore {
  return {
    db,
    readOnly,
    ...(snapshotDirectory ? { snapshotDirectory } : {}),
    ...(snapshotSource ? { snapshotSource } : {}),
    storageVersion,
    projectRoot: "",
    closed: false,
    readAbort: new AbortController(),
    readTasks: new Set(),
    cache,
    views: new Map(),
    residentCache: newIndexCache(),
  };
}
export async function openArchitectureStore(
  root: string,
  options: {
    readOnly?: boolean;
    /** Limit each lock wait for a read-only diagnostic. */
    readLockWaitMs?: number;
    writer?: HistoryWriter;
    /** Indexes presented by checkpoint ID, shared with the project's other
     * stores of one session: a checkpoint's index never changes, so the
     * writer reuses what the reader already built. */
    indexCache?: Map<string, FrozenIndex>;
  } = {},
) {
  const project = (await checkProjectFiles(root))?.id;
  const wait =
    options.readOnly && options.readLockWaitMs !== undefined
      ? { timeout: options.readLockWaitMs }
      : {};
  const { file, databaseFile, snapshotDirectory, snapshotSource } =
    await prepareStorageFile(root, options.readOnly, wait);
  // The file the connection reads: the same before and after opening, or
  // unknown (replaced meanwhile), so nothing read from it is kept.
  const before = fileIdentity(databaseFile);
  const db = openDatabase(databaseFile, {
    readOnly: options.readOnly ?? false,
    ...wait,
  });
  const opened = before === fileIdentity(databaseFile) ? before : null;
  try {
    const version = storedVersionOnOpen(db);
    if (options.readOnly) {
      if (project) checkStoreProject(db, project);
      return Object.assign(
        createStore(
          db,
          true,
          snapshotDirectory,
          snapshotSource,
          Number(version),
          options.indexCache,
        ),
        { opened },
      );
    }
    prepareJournal(db);
    await withWriteLock(db, () => migrateSchema(db, version));
    if (project && checkStoreProject(db, project))
      await withWriteLock(db, () => recordStoreProject(db, project));
    await chmod(file, 0o600);
    const store = createStore(
      db,
      false,
      undefined,
      undefined,
      undefined,
      options.indexCache,
    );
    store.projectRoot = root;
    store.opened = opened;
    // Code link writes marked by triggers (code-link-changes.ts).
    if (codeLinkMark(db) === null)
      await withWriteLock(db, () => markCodeLinkChanges(db));
    const author = options.writer ? undefined : await authorHere(root);
    store.recorded = createRecordedHistory(
      db,
      options.writer ?? localHistoryWriter(root, author!),
      () => enforceHistorySpace(db, root),
    );
    if (author !== undefined) await dropLoginName(store, author);
    // Fills the rows for a store made before they existed, and catches up
    // after any change made while they were not refreshed.
    await refreshStorePlanRowsLocked(store);
    // The quota's bytes kept by triggers (store-accounting.ts), summed once
    // for a store that does not keep them yet, or kept for another version.
    const counted = storedVersion(db, store.storageVersion);
    if (keptRetainedBytes(db, counted) === undefined)
      await withWriteLock(db, () => keepRetainedBytes(db, counted));
    return store;
  } catch (e) {
    db.close();
    if (snapshotDirectory)
      rmSync(snapshotDirectory, { recursive: true, force: true });
    throw e;
  }
}
export async function storeSnapshotChanged(store: ArchitectureStore) {
  return snapshotChanged(store.snapshotSource);
}
function version(store: ArchitectureStore) {
  return storedVersion(store.db, store.storageVersion);
}
export function storeRetainedBytes(store: ArchitectureStore) {
  return retainedBytes(store.db, version(store));
}
function writable(store: ArchitectureStore) {
  if (store.readOnly)
    throw new ArchitectureConflict("This architecture is open read-only.");
}
/** Read-only byte accounting using the same blob identity as save. */
export function storeContentStorage(
  store: ArchitectureStore,
  documents: readonly ArchitectureDocument[],
) {
  return contentStorage(store.db, version(store), documents);
}
/** Before a save: recorded digests in the one form (`adoptDigestForm`),
 * so the save records only what it changes. */
async function currentDigestForm(store: ArchitectureStore) {
  if (digestFormCurrent(store.db)) return;
  const headId = activeRevisionId(store.db);
  const head = headId ? await readStoreIndexKeptAsync(store, headId) : null;
  adoptDigestForm(store.db, head, headId, () => activeRevisionId(store.db));
}
export async function saveStoreCheckpoint(
  ...args: Parameters<typeof keepStoreCheckpoint>
) {
  return copyIndex(await keptStoreCheckpoint(...args));
}
/** `saveStoreCheckpoint` for a caller that does not read the saved index:
 * it is kept for later reads, with no copy made for the caller (a copy of
 * a large design's index is a visit per record). */
export async function keepStoreCheckpoint(
  ...args: Parameters<typeof keptStoreCheckpoint>
): Promise<void> {
  const [store, label, source, documents, given, expected, options, signal] =
    args;
  const delta = given ? null : loadDelta(store, documents);
  if (!delta) return void (await keptStoreCheckpoint(...args));
  loadSaveHooks.get(store.projectRoot)?.();
  // Saved as an edit is (prepared-save.ts), reading and recording only the
  // records the documents that changed can touch. A load saves what the
  // folder holds: the planning rules and record names `prepareSave` checks
  // (`regression`, `nameProblem`) refuse an edit, never a load, as the
  // whole save below refuses neither.
  await saveStorePreparedCheckpoint(
    store,
    label,
    source,
    documents,
    delta,
    expected,
    options,
    signal,
  );
}
/** Observe prepared saves only for the projects a test is measuring. */
export const loadSaveHooks = new Map<string, () => void>();
/** The save of `documents` over the store's head as an edit makes it
 * (`prepareSave`), when the store holds the head's index records and its
 * planning rows are the head's, and `documents` are in path order (the
 * order an edit's save indexes them in): only then is a save that reads the
 * head from them and records only what changed as quick as it is sure. Null
 * otherwise, and when preparing fails: preparing writes nothing, and the
 * whole save then runs (and refuses what it refuses). */
function loadDelta(
  store: ArchitectureStore,
  documents: ArchitectureDocument[],
): PreparedSave | null {
  const head = activeRevisionId(store.db);
  const record = head ? indexRecord(store.db, version(store), head) : null;
  // An edit's save indexes the documents in path order; the whole save, in
  // the order given (a load gives the store's private documents after the
  // folder's): the two are the same save only when those orders are.
  if (
    !head ||
    !record ||
    !inPathOrder(documents) ||
    !rowsAt(store, record.snapshot) ||
    !holdsRecordsOf(store.db, record.snapshot)
  )
    return null;
  try {
    return prepareSave(store, head, documents);
  } catch {
    return null;
  }
}
/** Saves a checkpoint; returns its index as kept for later reads, which
 * the caller must not change or hand on. */
async function keptStoreCheckpoint(
  store: ArchitectureStore,
  label: string,
  source: string,
  documents: ArchitectureDocument[],
  prepared?: FrozenIndex,
  expectedRevision?: string | null,
  options: CheckpointOptions = {},
  signal?: AbortSignal,
) {
  writable(store);
  await currentDigestForm(store);
  const saved = await withWriteLock(
    store.db,
    () =>
      saveCheckpoint(
        store.db,
        store.recorded!,
        version(store),
        store.projectRoot,
        // Kept for later reads only as a fresh read makes it: its documents
        // in path order (`snapshotDocuments`).
        (chosen, snapshot, index, expected) =>
          keepIndex(
            inPathOrder(index.documents)
              ? store.cache
              : new Map<string, FrozenIndex>(),
            chosen,
            snapshot,
            index,
            expected,
          ),
        label,
        source,
        documents,
        prepared,
        expectedRevision,
        store.prepareMeasurement
          ? { ...options, prepareMeasurement: store.prepareMeasurement }
          : options,
      ),
    signal,
  );
  await refreshStorePlanRowsLocked(store, signal);
  return saved;
}
/** The paths in the order SQLite sorts them (their UTF-8 bytes). */
const inPathOrder = (documents: readonly { path: string }[]) =>
  documents.every(
    (d, i) =>
      i === 0 ||
      Buffer.compare(Buffer.from(documents[i - 1]!.path), Buffer.from(d.path)) <
        0,
  );
/** `saveStoreCheckpoint` for a save prepared in the architecture worker
 * (prepared-save.ts): the store keeps no index of it. */
export async function saveStorePreparedCheckpoint(
  store: ArchitectureStore,
  label: string,
  source: string,
  documents: ArchitectureDocument[],
  prepared: PreparedSave,
  expectedRevision?: string | null,
  options: CheckpointOptions = {},
  signal?: AbortSignal,
) {
  writable(store);
  await currentDigestForm(store);
  const saved = await withWriteLock(
    store.db,
    () =>
      savePreparedCheckpoint(
        store.db,
        store.recorded!,
        version(store),
        store.projectRoot,
        label,
        source,
        documents,
        prepared,
        expectedRevision,
        store.prepareMeasurement
          ? { ...options, prepareMeasurement: store.prepareMeasurement }
          : options,
      ),
    signal,
  );
  await refreshStorePlanRowsLocked(store, signal);
  keepPreparedSide(store, saved.id, prepared);
  return saved;
}
/** Refreshes the planning-record rows under the write lock, only when they are behind. */
export async function refreshStorePlanRowsLocked(
  store: ArchitectureStore,
  signal?: AbortSignal,
) {
  if (
    planRowsFresh(store.db) &&
    planRowIndexesCurrent(store.db) &&
    planFactsCurrent(store.db)
  )
    return;
  await withWriteLock(store.db, () => refreshStorePlanRows(store), signal);
}
/** Brings the planning-record rows up to the active revision (plan-rows.ts). */
function refreshStorePlanRows(store: ArchitectureStore) {
  const active = activeRevisionId(store.db);
  refreshPlanRows(store.db, {
    paths: () => storeDocumentPaths(store, active),
    text: (path) => readDocument(store.db, version(store), active!, path).text,
  });
}
/** The paths of the active revision's (or `revision`'s) documents, in
 * path order, as its index lists them (no document is read). */
export function storeDocumentPaths(
  store: ArchitectureStore,
  revision: string | null = activeRevisionId(store.db),
): string[] {
  const snapshot = revision
    ? snapshotId(store.db, version(store), revision)
    : null;
  return snapshot
    ? store.db
        .prepare("SELECT path FROM documents WHERE revision = ? ORDER BY path")
        .all(snapshot)
        .map((r) => String(r.path))
    : [];
}
/** The active revision's (or `revision`'s) document paths, in path order
 * (as an index read lists them), and the SHA-256 of each text, read without
 * the texts. */
export function storeDocumentHashes(
  store: ArchitectureStore,
  revision: string | null = activeRevisionId(store.db),
): Map<string, string> {
  const snapshot = revision
    ? snapshotId(store.db, version(store), revision)
    : null;
  return new Map(
    snapshot
      ? store.db
          .prepare(
            "SELECT path, hash FROM documents WHERE revision = ? ORDER BY path",
          )
          .all(snapshot)
          .map((r): [string, string] => [String(r.path), String(r.hash)])
      : [],
  );
}
/** Whether the store retains revision `id`: a checkpoint (or a revision of
 * an older store) with its documents, none of them read. Its document rows
 * are checked against the identity its save recorded, as a read of its
 * index checks them: a missing or changed row is refused. */
export function storeHasRevision(store: ArchitectureStore, id: string) {
  return storeRevisionHash(store, id) !== null;
}
/** The checked digest of the retained paths and text hashes. A checkpoint
 * no longer in the store cannot vouch for a previous read. */
export function storeRevisionHash(store: ArchitectureStore, id: string) {
  const record = indexRecord(store.db, version(store), id);
  if (!record) return null;
  const rows = store.db
    .prepare("SELECT path, hash FROM documents WHERE revision = ?")
    .all(record.snapshot)
    .map((r) => ({ path: String(r.path), hash: String(r.hash) }));
  const { contentHash } = JSON.parse(record.json) as StoredIndexRecord;
  const digest = documentSetHash(rows);
  if (contentHash !== undefined && digest !== contentHash)
    throw Error("Stored architecture document identity mismatch");
  return rows.length ? digest : null;
}
/** The active revision (or `revision`) has a document at `path` (no
 * document is read). */
export function storeHasDocument(
  store: ArchitectureStore,
  path: string,
  revision: string | null = activeRevisionId(store.db),
): boolean {
  const snapshot = revision
    ? snapshotId(store.db, version(store), revision)
    : null;
  return (
    !!snapshot &&
    !!store.db
      .prepare("SELECT 1 FROM documents WHERE revision = ? AND path = ?")
      .get(snapshot, path)
  );
}
export function storeActiveRevisionId(store: ArchitectureStore): string | null {
  return activeRevisionId(store.db);
}
export function storeRevisions(
  store: ArchitectureStore,
  includeRecords = true,
) {
  return listRevisions(store.db, version(store), includeRecords);
}
export function storeRevisionPage(
  store: ArchitectureStore,
  offset: number,
  limit: number,
  query = "",
) {
  return revisionPage(store.db, version(store), offset, limit, query);
}
export function storeRevisionsById(
  store: ArchitectureStore,
  ids: readonly string[],
) {
  return revisionsById(store.db, version(store), ids);
}
/** Up to two saved checkpoint IDs that start with `prefix`: one is a match,
 * two mean the prefix is ambiguous. */
export function storeCheckpointsStartingWith(
  store: ArchitectureStore,
  prefix: string,
): string[] {
  return store.db
    .prepare("SELECT id FROM checkpoints WHERE substr(id,1,?)=? LIMIT 2")
    .all(prefix.length, prefix)
    .map((row) => String(row.id));
}
export function storeBranchPage(
  store: ArchitectureStore,
  state: BranchState,
  offset: number,
  limit: number,
) {
  return branchPage(
    store.db,
    version(store),
    activeRevisionId(store.db),
    state,
    offset,
    limit,
  );
}
export function storeBranchCounts(store: ArchitectureStore) {
  return branchCounts(store.db, version(store), activeRevisionId(store.db));
}
export function storeBranchesAmong(
  store: ArchitectureStore,
  ids: readonly string[],
) {
  return branchesAmong(
    store.db,
    version(store),
    activeRevisionId(store.db),
    ids,
  );
}
export function storeBranchOf(store: ArchitectureStore, id: string) {
  return branchOf(store.db, version(store), activeRevisionId(store.db), id);
}
export function storeChildCount(store: ArchitectureStore, id: string) {
  return childCount(store.db, version(store), id);
}
export function storeReviewHistory(
  store: ArchitectureStore,
  checkpoint: string,
  offset = 0,
  limit = 20,
) {
  return reviewHistory(store.db, version(store), checkpoint, offset, limit);
}
export function storeWithdrawalHistory(
  store: ArchitectureStore,
  id: string,
  offset = 0,
  limit = 20,
) {
  return withdrawalHistory(store.db, version(store), id, offset, limit);
}
export async function reviewStoreBranch(
  store: ArchitectureStore,
  tip: string,
  expectedActive: string,
  metadata: { reviewer?: string; reason?: string } = {},
  signal?: AbortSignal,
) {
  writable(store);
  return withWriteLock(
    store.db,
    () =>
      reviewBranch(
        store.db,
        store.recorded!,
        version(store),
        tip,
        expectedActive,
        metadata,
      ),
    signal,
  );
}
export async function withdrawStoreBranchReview(
  store: ArchitectureStore,
  id: string,
  expectedActive: string,
  metadata: { reviewer?: string; reason?: string } = {},
  signal?: AbortSignal,
) {
  writable(store);
  return withWriteLock(
    store.db,
    () =>
      withdrawBranchReview(
        store.db,
        store.recorded!,
        id,
        expectedActive,
        metadata,
      ),
    signal,
  );
}
/** Revision `id`'s whole index (the active revision's when left out), a
 * copy the caller may change; null when the store has no such revision. */
export function readStoreIndex(
  store: ArchitectureStore,
  id?: string,
): ArchitectureIndex | null {
  const index = readStoreIndexKept(store, id);
  return index && copyIndex(index);
}
/** `readStoreIndex` without the copy: the index the store keeps, frozen
 * (`keepIndex`), for a reader that only reads it. */
export function readStoreIndexKept(
  store: ArchitectureStore,
  id?: string,
): FrozenIndex | null {
  const record = indexRecord(store.db, version(store), id);
  if (!record) return null;
  const cached = store.cache.get(record.chosen);
  if (cached) return cached;
  const raw = JSON.parse(record.json) as StoredIndexRecord;
  const index =
    raw.indexVersion === architectureIndexVersion
      ? indexSchema.parse(raw)
      : indexArchitecture(snapshotDocuments(store, record));
  return keepIndex(
    store.cache,
    record.chosen,
    record.snapshot,
    index,
    raw.contentHash,
  );
}
/** Revision `id`'s records as readers ask for them (view.ts), from its
 * whole index; the active revision when `id` is left out; null when the
 * store has no such revision. Readers that look records up one at a time
 * across the design answer from memory here; `readStoreRowsView` reads
 * native records from the rows instead, for readers that read them a page
 * at a time. */
export function readStoreView(
  store: ArchitectureStore,
  id?: string,
): ArchitectureView | null {
  const index = readStoreIndexKept(store, id);
  return index && indexView(index);
}
/** `readStoreView`, indexing in the architecture worker when needed. */
export async function readStoreViewAsync(
  store: ArchitectureStore,
  id?: string,
): Promise<ArchitectureView | null> {
  const index = await readStoreIndexKeptAsync(store, id);
  return index && indexView(index);
}
/** `readStoreViewAsync` with the native plan's records read from the rows
 * while they reflect revision `id` (the active one), so none is held whole:
 * each lookup reads the rows, and a whole pass a page at a time. Any other
 * revision, or rows that are behind, is read from its whole index. */
export async function readStoreRowsView(
  store: ArchitectureStore,
  id?: string,
): Promise<ArchitectureView | null> {
  const view = rowsView(store, id);
  return view !== undefined ? view : readStoreViewAsync(store, id);
}
/** Revision `view.id`'s index as `readStoreIndex` presents it, without its
 * records and relationships, from a view of the revision (as
 * `readStoreRowsView` reads it): no record is read. */
export function storeIndexHeader(
  store: ArchitectureStore,
  view: ArchitectureView,
): ArchitectureIndex {
  const record = indexRecord(store.db, version(store), view.id);
  if (!record) throw Error(`Architecture revision ${view.id} not found`);
  // A view of the whole index holds its identity's warning already.
  const warning =
    view.nativeRows &&
    snapshotIdentityWarning(
      view.documents,
      record.snapshot,
      (JSON.parse(record.json) as StoredIndexRecord).contentHash,
    );
  return {
    schema: "pymtheg.architecture/v1",
    indexVersion: architectureIndexVersion,
    id: view.id,
    entities: [],
    edges: [],
    documents: view.documents.map((d) => ({ ...d })),
    warnings: [...view.warnings, ...(warning ? [warning] : [])],
    measurements: { ...view.measurements },
    snapshotHash: record.snapshot,
  };
}
/** The view of the active revision while the rows are current: its
 * documents other than the native plan's indexed (`indexResident`) and the
 * native records read from the rows (overlay-view.ts), so no read holds
 * them all. Undefined for any other revision, or when the rows are behind:
 * its index is read whole. A view kept after the rows moved on to another
 * revision reads its native records from its own documents instead. */
function rowsView(
  store: ArchitectureStore,
  id?: string,
): ArchitectureView | null | undefined {
  const side = rowsSide(store, indexRecord(store.db, version(store), id));
  return side && side.view;
}
/** `rowsView` with what it is made of (record-changes.ts). */
function rowsSide(
  store: ArchitectureStore,
  record: ReturnType<typeof indexRecord>,
): RecordSide | null | undefined {
  if (!record) return null;
  if (!rowsAt(store, record.snapshot)) return undefined;
  const kept = store.views.get(record.chosen);
  if (kept) return kept;
  // The rows' revision checked as an index read checks it.
  if (!storeHasRevision(store, record.chosen)) return null;
  // Its documents by hash and size: the plan's pages, whose records the
  // rows give, are not read.
  const documents = storedSnapshotDocuments(store, record);
  const native = storeNativeRecords(
    store,
    record.chosen,
    nativeDocumentsOf(documents),
  );
  const side = residentSide(store, documents, native, {
    id: record.chosen,
    nativeRows: true,
  });
  store.views.set(record.chosen, side);
  while (store.views.size > 2)
    store.views.delete(store.views.keys().next().value!);
  return side;
}
/** The side of the revision a prepared save just made, kept as `rowsSide`
 * would make it (the native records read from the rows) from the index the
 * save prepared: not indexed again. Only while that revision holds exactly
 * the prepared snapshot, the rows reflect it, and its native plan's
 * documents are those the prepared index held records of (a plan page that
 * does not parse is an ordinary document to the save's index, a native one
 * to the rows'); otherwise its side is made when it is read, as any other. */
function keepPreparedSide(
  store: ArchitectureStore,
  id: string,
  prepared: PreparedSave,
) {
  const record = indexRecord(store.db, version(store), id);
  if (
    !record ||
    record.snapshot !== prepared.id ||
    !rowsAt(store, record.snapshot) ||
    store.views.has(record.chosen)
  )
    return;
  const paths = nativeDocumentsOf(storedSnapshotDocuments(store, record));
  if (
    paths.length !== prepared.nativePaths.length ||
    paths.some((path, i) => path !== prepared.nativePaths[i])
  )
    return;
  const native = storeNativeRecords(store, record.chosen, paths);
  store.views.set(record.chosen, {
    view: overlayView(prepared.resident, native, {
      id: record.chosen,
      nativeRows: true,
    }),
    resident: prepared.resident,
    native,
  });
  while (store.views.size > 2)
    store.views.delete(store.views.keys().next().value!);
}
/** The rows reflect snapshot `snapshot`: it is the active revision's and
 * they are current. */
const rowsAt = (store: ArchitectureStore, snapshot: string) =>
  planRowsFresh(store.db) &&
  snapshotId(store.db, version(store), activeRevisionId(store.db) ?? "") ===
    snapshot;
/** A revision's side made from its documents and its native records:
 * the documents other than the native plan's indexed (with the store's
 * kept per-document results), the native records read where they are. */
export function residentSide(
  store: ArchitectureStore,
  documents: ArchitectureDocument[],
  native: NativeRecords,
  as: {
    id?: string;
    nativeRows?: true;
    /** Its stored documents were just checked (`checkStoredDocuments`). */
    textsChecked?: boolean;
  } = {},
): RecordSide {
  const { id, nativeRows } = as;
  try {
    store.residentCache.textsChecked = !!as.textsChecked;
    // Only stored revisions on this connection can share verified headings.
    // After a write, check the text again even if the hash column is unchanged.
    store.residentCache.headingState =
      id !== undefined && !store.db.isTransaction
        ? stateOf(store.db)
        : undefined;
    const resident = indexResident(
      documents,
      native,
      store.residentCache,
      store.measureCapacity,
    );
    return {
      view: overlayView(resident, native, {
        ...(id ? { id } : {}),
        ...(nativeRows ? { nativeRows } : {}),
      }),
      resident,
      native,
    };
  } finally {
    store.residentCache.headingState = undefined;
    store.residentCache.textsChecked = false;
    settleIndexCache(store.residentCache);
  }
}
/** The records of the native documents `paths` of revision `id` (pages it
 * holds): read from the rows while they reflect it (`whileCurrent`), else
 * from its documents. */
export function storeNativeRecords(
  store: ArchitectureStore,
  id: string,
  paths: readonly string[],
): NativeRecords {
  const record = indexRecord(store.db, version(store), id);
  if (!record) throw Error(`Architecture revision ${id} not found`);
  let own: NativeRecords | undefined;
  return whileCurrent(
    store.db,
    () => rowsAt(store, record.snapshot),
    nativeRecordsOfRows(store.db, paths),
    () =>
      (own ??= nativeRecordsOfDocuments(
        snapshotDocuments(store, record),
        new Set(paths),
      )),
  );
}
/** Revision `id`'s side as a save compares with it (record-changes.ts),
 * with its snapshot: from the rows while they are current, else from its
 * documents, in path order either way. Null without such a revision. */
export function storeRecordSide(
  store: ArchitectureStore,
  id: string,
  pages?: IndexCache,
): { side: RecordSide; snapshot: string } | null {
  const record = indexRecord(store.db, version(store), id);
  if (!record) return null;
  const rows = rowsSide(store, record);
  if (rows === null) return null;
  if (rows) return { side: rows, snapshot: record.snapshot };
  if (!storeHasRevision(store, record.chosen)) return null;
  return {
    side: documentSide(store, record, pages),
    snapshot: record.snapshot,
  };
}
/** Build the side of a revision whose document hashes have already been
 * checked and whose snapshot is not served by the current plan rows. */
function documentSide(
  store: ArchitectureStore,
  record: { chosen: string; snapshot: string },
  pages?: IndexCache,
): RecordSide {
  const documents = storedSnapshotDocuments(store, record);
  return residentSide(
    store,
    documents,
    revisionNativeRecords(store, documents, pages),
    { id: record.chosen },
  );
}
/** The native records of a revision other than the rows' (its stored
 * `documents`): a page the rows hold, read as a plan at the same text (its
 * facts, `plan_documents`, are of that hash under the current rule), is
 * read from the rows while they reflect the active revision; each other
 * page from its own text. A revision near the active one parses only the
 * pages changed since. */
function revisionNativeRecords(
  store: ArchitectureStore,
  documents: readonly ArchitectureDocument[],
  pages?: IndexCache,
): NativeRecords {
  const paths = nativeDocumentsOf(documents);
  const active = activeRevisionId(store.db);
  const record = active ? indexRecord(store.db, version(store), active) : null;
  // A page the rows left out (not read as a plan) has no facts, and facts
  // an earlier version left for a document the active revision no longer
  // holds are not the rows': either page's text is read, as a whole read
  // reads it.
  const held = new Map<string, string>();
  if (record && rowsAt(store, record.snapshot) && hasPlanFacts(store.db))
    for (const row of store.db
      .prepare(
        "SELECT f.document, f.hash FROM plan_documents AS f JOIN documents AS d ON d.revision = ? AND d.path = f.document AND d.hash = f.hash WHERE f.rule = ?",
      )
      .all(record.snapshot, factsRule))
      held.set(String(row.document), String(row.hash));
  const hashes = new Map(
    documents.map((d) => [d.path, documentHash(undefined, d)]),
  );
  const same = paths.filter((path) => held.get(path) === hashes.get(path));
  const changed = new Set(
    paths.filter((path) => held.get(path) !== hashes.get(path)),
  );
  if (!same.length) return nativeRecordsOfDocuments(documents, changed, pages);
  return mergeNative(
    storeNativeRecords(store, active!, same),
    nativeRecordsOfDocuments(documents, changed, pages),
    documents.map((d) => d.path),
  );
}
/** Revision `id`'s view for a reader of a few of its records
 * (`projectEvidenceSnapshot`): its side (`storeRecordSide`), so no whole
 * index of it is made or kept. A revision whose stored documents are none,
 * or not those its save recorded, is read whole as `readStoreViewAsync`
 * reads it (empty, or with its identity warning). The active revision is
 * its rows' view (`readStoreRowsView`). */
export async function readStoreRevisionView(
  store: ArchitectureStore,
  id: string,
  pages?: IndexCache,
): Promise<ArchitectureView | null> {
  // The active revision is read as its rows' view, which checks its
  // document rows as a read of its index does.
  if (id === activeRevisionId(store.db)) return readStoreRowsView(store, id);
  const record = indexRecord(store.db, version(store), id);
  if (!record) return null;
  const rows = store.db
    .prepare("SELECT path, hash FROM documents WHERE revision = ?")
    .all(record.snapshot)
    .map((r) => ({ path: String(r.path), hash: String(r.hash) }));
  const { contentHash } = JSON.parse(record.json) as StoredIndexRecord;
  if (
    !rows.length ||
    (contentHash !== undefined && documentSetHash(rows) !== contentHash) ||
    // A legacy snapshot this locale cannot rebuild is read with the
    // warning a whole read gives it.
    (contentHash === undefined &&
      snapshotIdentityWarning(rows, record.snapshot, undefined))
  )
    return readStoreViewAsync(store, id);
  // A named checkpoint may share the active snapshot. Otherwise use the
  // revision checked above without reading and hashing its manifest again.
  const current = rowsSide(store, record);
  return current === undefined
    ? documentSide(store, record, pages).view
    : (current?.view ?? null);
}
/** `readStoreIndex`, indexing in the architecture worker when needed. */
export async function readStoreIndexAsync(
  store: ArchitectureStore,
  id?: string,
): Promise<ArchitectureIndex | null> {
  const index = await readStoreIndexKeptAsync(store, id);
  return index && copyIndex(index);
}
/** `readStoreIndexKept`, indexing in the architecture worker when needed. */
export async function readStoreIndexKeptAsync(
  store: ArchitectureStore,
  id?: string,
): Promise<FrozenIndex | null> {
  const task = readInWorker(store, id);
  store.readTasks.add(task);
  try {
    return await task;
  } finally {
    store.readTasks.delete(task);
  }
}
async function readInWorker(
  store: ArchitectureStore,
  id?: string,
): Promise<FrozenIndex | null> {
  if (store.closed || store.readAbort.signal.aborted)
    throw Error("Architecture reader is closed");
  const record = indexRecord(store.db, version(store), id);
  if (!record) return null;
  const cached = store.cache.get(record.chosen);
  if (cached) return cached;
  const raw = JSON.parse(record.json) as StoredIndexRecord;
  const index =
    raw.indexVersion === architectureIndexVersion
      ? indexSchema.parse(raw)
      : await indexInWorker(
          snapshotDocuments(store, record),
          store.readAbort.signal,
        );
  return keepIndex(
    store.cache,
    record.chosen,
    record.snapshot,
    index,
    raw.contentHash,
  );
}
/** Every document of a checkpoint's snapshot, in path order. */
function snapshotDocuments(
  store: ArchitectureStore,
  record: { chosen: string; snapshot: string },
) {
  return store.db
    .prepare("SELECT path FROM documents WHERE revision=? ORDER BY path")
    .all(record.snapshot)
    .map((d) => readStoreDocument(store, record.chosen, String(d.path)));
}
/** Whether the store keeps its texts in UTF-8 (`PRAGMA encoding`). */
const encodings = new WeakMap<Database, boolean>();
const utf8 = (store: ArchitectureStore) => {
  let known = encodings.get(store.db);
  if (known === undefined)
    encodings.set(
      store.db,
      (known = store.db.prepare("PRAGMA encoding").get()?.encoding === "UTF-8"),
    );
  return known;
};
/** Checks every document of revision `id` as a read of it does, one at a
 * time, keeping none (a chunked text is hashed chunk by chunk, never
 * joined): a text not stored as its hash says is refused now (as any
 * read of it is). A save whose head documents it did not read (stored
 * documents) checks them so before it writes anything. Asked again before
 * anything was written to the database, the last check still holds. */
export function checkStoredDocuments(store: ArchitectureStore, id: string) {
  const v = version(store);
  // A rollback undoes a transaction's writes without moving the state back.
  const state = store.db.isTransaction ? undefined : stateOf(store.db);
  if (
    state !== undefined &&
    store.textsChecked?.id === id &&
    store.textsChecked.state === state
  )
    return;
  const snapshot = snapshotId(store.db, v, id);
  if (v !== 1 && utf8(store) && snapshot)
    checkDocumentsUtf8(store.db, v, id, snapshot);
  else
    for (const path of storeDocumentPaths(store, id))
      readStoreDocument(store, id, path);
  if (state !== undefined && stateOf(store.db) === state)
    store.textsChecked = { id, state };
}
/** `snapshotDocuments` as stored documents (stored-document.ts): each one's
 * hash and size read from the store (a chunked text's size summed from its
 * chunks), its text read only when asked. A document whose
 * size cannot be read so (a store that keeps texts in its documents, or a
 * text not stored as it should be) is read. */
function storedSnapshotDocuments(
  store: ArchitectureStore,
  record: { chosen: string; snapshot: string },
): ArchitectureDocument[] {
  const v = version(store);
  // Read UTF-8 sizes from the compressed header or the original text.
  // A chunk list that is not a JSON array
  // gives no size: the document is read, and refused as a read refuses it.
  if (v === 1 || !utf8(store)) return snapshotDocuments(store, record);
  const parts = chunkedStorage(v) ? "b.parts" : "NULL";
  const size = (column: string) =>
    `CASE WHEN typeof(${column})='blob' THEN pym_packed_size(substr(${column},1,4)) ELSE length(CAST(${column} AS BLOB)) END`;
  const read = (path: string) =>
    readStoreDocument(store, record.chosen, path).text;
  return store.db
    .prepare(
      `SELECT d.path, d.hash, CASE WHEN b.hash IS NULL THEN NULL WHEN ${parts} IS NULL THEN ${size("b.text")} WHEN NOT json_valid(${parts}) THEN NULL WHEN json_type(${parts}) <> 'array' THEN NULL ELSE (SELECT CASE WHEN count(c.hash) = json_array_length(${parts}) THEN sum(${size("c.text")}) END FROM json_each(${parts}) AS j LEFT JOIN blob_chunks AS c ON c.hash = j.value) END AS bytes FROM documents AS d LEFT JOIN blobs AS b ON b.hash = d.hash WHERE d.revision = ? ORDER BY d.path`,
    )
    .all(record.snapshot)
    .map((r) =>
      typeof r.bytes === "number"
        ? storedDocument(String(r.path), String(r.hash), r.bytes, read)
        : readStoreDocument(store, record.chosen, String(r.path)),
    );
}
/** Revision `id`'s documents as stored documents (`storedSnapshotDocuments`),
 * in path order: each text read when asked and not kept. Null without the
 * revision. */
export function storeStoredDocuments(
  store: ArchitectureStore,
  id: string,
): ArchitectureDocument[] | null {
  const record = indexRecord(store.db, version(store), id);
  if (!record || !storeHasRevision(store, record.chosen)) return null;
  return storedSnapshotDocuments(store, record);
}
export async function closeStoreReadWorkers(store: ArchitectureStore) {
  store.readAbort.abort();
  await Promise.allSettled([...store.readTasks]);
}
/** Reads documents of one revision, each at most once: a save reads the
 * head's documents for both the current and the next design. */
export function storeDocumentReader(
  store: ArchitectureStore,
  revision: string,
) {
  const read = new Map<string, ArchitectureDocument>();
  return (path: string): ArchitectureDocument => {
    let document = read.get(path);
    if (!document)
      read.set(path, (document = readStoreDocument(store, revision, path)));
    return document;
  };
}
export function readStoreDocument(
  store: ArchitectureStore,
  revision: string,
  path: string,
): ArchitectureDocument {
  return readDocument(store.db, version(store), revision, path);
}
export function findStoreDocument(
  store: ArchitectureStore,
  revision: string,
  path: string,
): ArchitectureDocument | undefined {
  return findDocument(store.db, version(store), revision, path);
}
/** How some Markdown documents of a revision begin (store-content.ts). */
export function storeDocumentBeginnings(
  store: ArchitectureStore,
  revision: string,
  after: string,
  length: number,
) {
  return documentBeginnings(store.db, version(store), revision, after, length);
}
/** A document text the store retains, by its hash; null when it holds no
 * such text (or keeps texts in its documents only, version 1). */
export function storeTextOfHash(
  store: ArchitectureStore,
  key: string,
): string | null {
  if (version(store) === 1) return null;
  const text = blobText(store.db, version(store), key);
  return text !== null && hash(text) === key ? text : null;
}
/**
 * One revision as a portable bundle. Documents a private source holds are
 * left out, with their import inventories and registry entries (as the
 * committed design folder holds them, design-local.ts), and the index is
 * built from what is left; the checkpoint's label and source go too.
 */
export function exportStoreBundle(store: ArchitectureStore, revision: string) {
  const index = readStoreIndexKept(store, revision);
  if (!index) throw Error("Unknown architecture revision");
  const stored = index.documents.map((d) =>
    readStoreDocument(store, revision, d.path),
  );
  const pairs = (documents: readonly ArchitectureDocument[]) =>
    documents.map((d) => ({ path: d.path, hash: hash(d.text) }));
  if (documentSetHash(pairs(stored)) !== documentSetHash(index.documents))
    throw Error("Stored architecture document identity mismatch");
  const documents = sharedDesign(stored);
  const contentHash = documentSetHash(pairs(documents));
  const whole = contentHash === documentSetHash(index.documents);
  // The caller's own copy: the kept index is lent only for this read.
  const shared = whole
    ? copyIndex(index)
    : {
        ...indexArchitecture(documents),
        id: index.id,
        snapshotHash: contentHash,
      };
  return {
    schema: "pymtheg.architecture-bundle/v3",
    contentHash,
    // A checkpoint's label and source may name a private source.
    ...(whole
      ? { revision: storeRevisions(store).find((r) => r.id === revision) }
      : {}),
    index: shared,
    documents,
  };
}
export function exportStoreRecordedHistory(store: ArchitectureStore) {
  return exportRecordedHistory(store.db);
}
/** Stored code links (R1-D). Older or read-only stores without the table have none. */
export function storeCodeLinkRows(store: ArchitectureStore) {
  return codeLinkRows(store.db);
}
/** A record's active code links (store-records.ts). */
export function storeRecordCodeLinkRows(
  store: ArchitectureStore,
  record: string,
) {
  return recordCodeLinkRows(store.db, record);
}
/** One code link by its ID, active or removed. */
export function storeCodeLinkRowById(store: ArchitectureStore, id: string) {
  return codeLinkRowById(store.db, id);
}
/** Adds, updates (value) or removes (null) the active code link under `key`, with a
 * recorded change in the same transaction. Re-adding a removed key gets a new
 * UUID with a `previous` reference (recorded-history rule). `onlyIfAbsent`
 * returns the existing active link instead of updating it. */
export async function writeStoreCodeLink(
  store: ArchitectureStore,
  key: string,
  value: Record<string, unknown> | null,
  onlyIfAbsent = false,
  signal?: AbortSignal,
): Promise<{ id: string; changed: boolean }> {
  writable(store);
  return withWriteLock(
    store.db,
    () => writeCodeLink(store.db, store.recorded!, key, value, onlyIfAbsent),
    signal,
  );
}
/** Several code link changes in one transaction: all are made, or none. */
export async function writeStoreCodeLinks(
  store: ArchitectureStore,
  changes: Parameters<typeof writeCodeLinks>[2],
  signal?: AbortSignal,
): Promise<{ id: string; changed: boolean }[]> {
  writable(store);
  return withWriteLock(
    store.db,
    () => writeCodeLinks(store.db, store.recorded!, changes),
    signal,
  );
}
/** The portable history archive; a private source's documents are left
 * out unless `includePrivate` (store-history.ts). */
export function exportStoreHistory(
  store: ArchitectureStore,
  options: { includePrivate?: boolean } = {},
) {
  return exportHistory(store.db, version(store), options).archive;
}
/** The archive with the count of private paths it left out. */
export function exportStoreHistoryReport(
  store: ArchitectureStore,
  options: { includePrivate?: boolean } = {},
) {
  return exportHistory(store.db, version(store), options);
}
export async function importStoreHistory(
  store: ArchitectureStore,
  raw: unknown,
  expectedActive?: string | null,
) {
  return commitStoreHistory(store, validateHistory(raw), expectedActive);
}
/** The coordinator supplies an archive whose content was validated in its owned worker. */
export async function commitStoreHistory(
  store: ArchitectureStore,
  archive: import("zod").infer<typeof historySchema>,
  expectedActive?: string | null,
  signal?: AbortSignal,
) {
  writable(store);
  const committed = await withWriteLock(
    store.db,
    () =>
      commitValidatedHistory(
        store.db,
        version(store),
        archive,
        store.recorded!.quota,
        expectedActive,
      ),
    signal,
  );
  await refreshStorePlanRowsLocked(store, signal);
  return committed;
}
export class UnknownArchitectureRevision extends Error {}

export function searchStore(
  store: ArchitectureStore,
  revision: string,
  query: string,
) {
  return searchStorePage(store, revision, query).matches;
}
export function searchStorePage(
  store: ArchitectureStore,
  revision: string,
  query: string,
  offset = 0,
  limit = 100,
) {
  // Check the document list and search it in the same snapshot, even if
  // another session prunes the revision during the request.
  const { db } = store;
  const own = !db.isTransaction;
  if (own) db.exec("BEGIN");
  try {
    if (!storeHasRevision(store, revision))
      throw new UnknownArchitectureRevision("Unknown architecture revision");
    // A caller's transaction may roll back without advancing the counters.
    return searchPage(
      db,
      version(store),
      revision,
      query,
      offset,
      limit,
      own ? stateOf(db) : undefined,
    );
  } finally {
    if (own) db.exec("COMMIT");
  }
}
/** A session's recovery draft (`key`: a Studio tab's), and a draft another
 * session left that this one may take over. */
export function readStoreDraft(
  store: ArchitectureStore,
  key: string = sharedDraftKey,
  /** Which other session's draft to offer first (otherDraft). */
  prefer?: (writer: DraftWriter | null) => boolean,
) {
  const own = readDraft(store.db, key),
    elsewhere = own.draft ? null : otherDraft(store.db, key, prefer);
  return elsewhere
    ? { ...own, elsewhere }
    : { ...own, ownWriter: own.draft ? draftWriter(store.db, key) : null };
}
/** Session `key`'s draft is kept by `writer` from now on (claimDraft). */
export async function claimStoreDraft(
  store: ArchitectureStore,
  key: string,
  writer: DraftWriter,
  version: number,
) {
  writable(store);
  return withWriteLock(store.db, () =>
    claimDraft(store.db, key, writer, version),
  );
}
export async function saveStoreDraft(
  store: ArchitectureStore,
  expectedVersion: number,
  raw: unknown,
  signal?: AbortSignal,
  key: string = sharedDraftKey,
  writer?: DraftWriter,
) {
  writable(store);
  return withWriteLock(
    store.db,
    () =>
      saveDraft(
        store.db,
        store.recorded!,
        store.projectRoot,
        expectedVersion,
        raw,
        key,
        writer,
      ),
    signal,
  );
}
/** Session `key` takes over the draft session `from` left. */
export async function adoptStoreDraft(
  store: ArchitectureStore,
  key: string,
  expectedVersion: number,
  from: string,
  fromVersion: number,
  writer?: DraftWriter,
) {
  writable(store);
  return withWriteLock(store.db, () =>
    adoptDraft(
      store.db,
      store.recorded!,
      key,
      expectedVersion,
      from,
      fromVersion,
      writer,
    ),
  );
}
export function storeStorageStats(store: ArchitectureStore) {
  return storageStats(store.db, version(store));
}
export function closeArchitectureStore(store: ArchitectureStore) {
  if (store.closed) return;
  store.readAbort.abort();
  store.db.close();
  store.closed = true;
  if (store.snapshotDirectory)
    rmSync(store.snapshotDirectory, { recursive: true, force: true });
}
