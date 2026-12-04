// SPDX-License-Identifier: MIT
/** The planning database: checkpoints of architecture documents, their
 * branch acknowledgements, the recovery draft and code links, with a
 * recorded change for every shared write. The work is done by plain
 * functions in the `store-*` modules; this class owns the open database,
 * its read-only flag, the index cache and the background index readers. */
import {
  RecordedHistory,
  exportRecordedHistory,
  type HistoryWriter,
} from "../storage/recorded-history.js";
import { localHistoryWriter } from "../storage/writer.js";
import { openDatabase } from "../storage/local.js";
import { rmSync } from "node:fs";
import { chmod } from "node:fs/promises";
import type { DatabaseSync as Database } from "node:sqlite";
import { architectureLimits } from "./limits.js";
import {
  documentSetHash,
  validateHistory,
  type historySchema,
} from "./history.js";
import { indexInWorker } from "./runner.js";
import { ArchitectureConflict } from "./import-merge.js";
import { hash } from "../shared/identity.js";
import {
  architectureIndexVersion,
  indexArchitecture,
  indexSchema,
  type ArchitectureDocument,
  type ArchitectureIndex,
} from "./model.js";
import {
  contentStorage,
  retainedBytes,
  storageStats,
  storedVersion,
} from "./store-accounting.js";
import {
  indexRecord,
  presentIndex,
  readDocument,
  saveCheckpoint,
  searchPage,
} from "./store-content.js";
import { commitValidatedHistory, exportHistory } from "./store-history.js";
import {
  migrateSchema,
  prepareStorageFile,
  snapshotChanged,
  storedVersionOnOpen,
  type SnapshotSource,
} from "./store-open.js";
import {
  activeRevisionId,
  codeLinkRows,
  readDraft,
  saveDraft,
  writeCodeLink,
} from "./store-records.js";
import {
  listRevisions,
  reviewBranch,
  reviewHistory,
  withdrawBranchReview,
  withdrawalHistory,
} from "./store-reviews.js";

export { readArchitectureFolder } from "./store-folder.js";

/** Stored index JSON: a full index at the current version, or a rebuild marker. */
type StoredIndexRecord = { indexVersion?: number; contentHash?: string };

export class ArchitectureStore {
  private recorded?: RecordedHistory;
  private projectRoot = "";
  private closed = false;
  private readAbort = new AbortController();
  private readTasks = new Set<Promise<ArchitectureIndex | null>>();
  private cache = new Map<string, ArchitectureIndex>();
  private constructor(
    private db: Database,
    private readOnly = false,
    private snapshotDirectory?: string,
    private snapshotSource?: SnapshotSource,
    private storageVersion = 7,
  ) {}
  static async open(
    root: string,
    options: { readOnly?: boolean; writer?: HistoryWriter } = {},
  ) {
    const { file, databaseFile, snapshotDirectory, snapshotSource } =
      await prepareStorageFile(root, options.readOnly);
    const db = openDatabase(databaseFile, {
      readOnly: options.readOnly ?? false,
    });
    try {
      const version = storedVersionOnOpen(db);
      if (options.readOnly)
        return new ArchitectureStore(
          db,
          true,
          snapshotDirectory,
          snapshotSource,
          Number(version),
        );
      migrateSchema(db, version);
      await chmod(file, 0o600);
      const store = new ArchitectureStore(db);
      store.projectRoot = root;
      store.recorded = new RecordedHistory(
        db,
        options.writer ?? localHistoryWriter(root),
        () => {
          if (store.retainedBytes() > architectureLimits.retainedBytes)
            throw Error("Recorded history exceeds retained-content quota");
        },
      );
      return store;
    } catch (e) {
      db.close();
      if (snapshotDirectory)
        rmSync(snapshotDirectory, { recursive: true, force: true });
      throw e;
    }
  }
  async snapshotChanged() {
    return snapshotChanged(this.snapshotSource);
  }
  private version() {
    return storedVersion(this.db, this.storageVersion);
  }
  private retainedBytes() {
    return retainedBytes(this.db, this.version());
  }
  private writable() {
    if (this.readOnly)
      throw new ArchitectureConflict("This architecture is open read-only.");
  }
  /** Read-only byte accounting using the same blob identity as save. */
  contentStorage(documents: readonly ArchitectureDocument[]) {
    return contentStorage(this.db, documents);
  }
  save(
    label: string,
    source: string,
    documents: ArchitectureDocument[],
    prepared?: ArchitectureIndex,
    expectedRevision?: string | null,
    options: { skipUnchanged?: boolean } = {},
  ) {
    this.writable();
    return saveCheckpoint(
      this.db,
      this.recorded!,
      this.version(),
      this.projectRoot,
      (chosen, snapshot, index, expected) =>
        this.presentIndex(chosen, snapshot, index, expected),
      label,
      source,
      documents,
      prepared,
      expectedRevision,
      options,
    );
  }
  activeRevisionId(): string | null {
    return activeRevisionId(this.db);
  }
  revisions(includeRecords = true) {
    return listRevisions(this.db, this.version(), includeRecords);
  }
  reviewHistory(checkpoint: string, offset = 0, limit = 20) {
    return reviewHistory(this.db, this.version(), checkpoint, offset, limit);
  }
  withdrawalHistory(id: string, offset = 0, limit = 20) {
    return withdrawalHistory(this.db, this.version(), id, offset, limit);
  }
  reviewBranch(
    tip: string,
    expectedActive: string,
    metadata: { reviewer?: string; reason?: string } = {},
  ) {
    this.writable();
    return reviewBranch(
      this.db,
      this.recorded!,
      this.version(),
      tip,
      expectedActive,
      metadata,
    );
  }
  withdrawBranchReview(
    id: string,
    expectedActive: string,
    metadata: { reviewer?: string; reason?: string } = {},
  ) {
    this.writable();
    return withdrawBranchReview(
      this.db,
      this.recorded!,
      this.version(),
      id,
      expectedActive,
      metadata,
    );
  }
  private presentIndex(
    chosen: string,
    snapshot: string,
    index: ArchitectureIndex,
    expectedContentHash?: string,
  ): ArchitectureIndex {
    return presentIndex(
      this.cache,
      chosen,
      snapshot,
      index,
      expectedContentHash,
    );
  }
  read(id?: string): ArchitectureIndex | null {
    const record = indexRecord(this.db, this.version(), id);
    if (!record) return null;
    const cached = this.cache.get(record.chosen);
    if (cached) return structuredClone(cached);
    const raw = JSON.parse(record.json) as StoredIndexRecord;
    const index =
      raw.indexVersion === architectureIndexVersion
        ? indexSchema.parse(raw)
        : indexArchitecture(this.snapshotDocuments(record));
    return this.presentIndex(
      record.chosen,
      record.snapshot,
      index,
      raw.contentHash,
    );
  }
  async readAsync(id?: string): Promise<ArchitectureIndex | null> {
    const task = this.readInWorker(id);
    this.readTasks.add(task);
    try {
      return await task;
    } finally {
      this.readTasks.delete(task);
    }
  }
  private async readInWorker(id?: string): Promise<ArchitectureIndex | null> {
    if (this.closed || this.readAbort.signal.aborted)
      throw Error("Architecture reader is closed");
    const record = indexRecord(this.db, this.version(), id);
    if (!record) return null;
    const cached = this.cache.get(record.chosen);
    if (cached) return structuredClone(cached);
    const raw = JSON.parse(record.json) as StoredIndexRecord;
    const index =
      raw.indexVersion === architectureIndexVersion
        ? indexSchema.parse(raw)
        : await indexInWorker(
            this.snapshotDocuments(record),
            this.readAbort.signal,
          );
    return this.presentIndex(
      record.chosen,
      record.snapshot,
      index,
      raw.contentHash,
    );
  }
  /** Every document of a checkpoint's snapshot, in path order. */
  private snapshotDocuments(record: { chosen: string; snapshot: string }) {
    return this.db
      .prepare("SELECT path FROM documents WHERE revision=? ORDER BY path")
      .all(record.snapshot)
      .map((d) => this.document(record.chosen, String(d.path)));
  }
  async closeReadWorkers() {
    this.readAbort.abort();
    await Promise.allSettled([...this.readTasks]);
  }
  document(revision: string, path: string): ArchitectureDocument {
    return readDocument(this.db, this.version(), revision, path);
  }
  export(revision: string) {
    const index = this.read(revision);
    if (!index) throw Error("Unknown architecture revision");
    const documents = index.documents.map((d) =>
      this.document(revision, d.path),
    );
    const actualHash = documentSetHash(
      documents.map((d) => ({ path: d.path, hash: hash(d.text) })),
    );
    if (actualHash !== documentSetHash(index.documents))
      throw Error("Stored architecture document identity mismatch");
    return {
      schema: "pymtheg.architecture-bundle/v3",
      contentHash: actualHash,
      revision: this.revisions().find((r) => r.id === revision),
      index,
      documents,
    };
  }
  exportRecordedHistory() {
    return exportRecordedHistory(this.db);
  }
  /** Stored code links (R1-D). Older or read-only stores without the table have none. */
  codeLinkRows() {
    return codeLinkRows(this.db);
  }
  /** Adds, updates (value) or removes (null) the active code link under `key`, with a
   * recorded change in the same transaction. Re-adding a removed key gets a new
   * UUID with a `previous` reference (recorded-history rule). `onlyIfAbsent`
   * returns the existing active link instead of updating it. */
  writeCodeLink(
    key: string,
    value: Record<string, unknown> | null,
    onlyIfAbsent = false,
  ): { id: string; changed: boolean } {
    this.writable();
    return writeCodeLink(this.db, this.recorded!, key, value, onlyIfAbsent);
  }
  exportHistory() {
    return exportHistory(this.db, this.version());
  }
  importHistory(raw: unknown, expectedActive?: string | null) {
    return this.commitValidatedHistory(validateHistory(raw), expectedActive);
  }
  /** The coordinator supplies an archive whose content was validated in its owned worker. */
  commitValidatedHistory(
    archive: import("zod").infer<typeof historySchema>,
    expectedActive?: string | null,
  ) {
    this.writable();
    return commitValidatedHistory(
      this.db,
      this.version(),
      archive,
      expectedActive,
    );
  }
  search(revision: string, query: string) {
    return this.searchPage(revision, query).matches;
  }
  searchPage(revision: string, query: string, offset = 0, limit = 100) {
    if (!this.read(revision)) throw Error("Unknown architecture revision");
    return searchPage(this.db, this.version(), revision, query, offset, limit);
  }
  readDraft() {
    return readDraft(this.db);
  }
  saveDraft(expectedVersion: number, raw: unknown) {
    this.writable();
    return saveDraft(
      this.db,
      this.recorded!,
      this.projectRoot,
      expectedVersion,
      raw,
    );
  }
  storageStats() {
    return storageStats(this.db, this.version());
  }
  close() {
    if (this.closed) return;
    this.readAbort.abort();
    this.db.close();
    this.closed = true;
    if (this.snapshotDirectory)
      rmSync(this.snapshotDirectory, { recursive: true, force: true });
  }
}
