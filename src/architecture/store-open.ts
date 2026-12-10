// SPDX-License-Identifier: MIT
/** Locating, opening and migrating the planning database file. */
import { beginImmediate } from "../storage/write-lock.js";
import { createHash } from "node:crypto";
import { createReadStream, rmSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync as Database } from "node:sqlite";
import { openDatabase, storageDirectory } from "../storage/local.js";
import { initializeRecordedHistory } from "../storage/recorded-history.js";
import { legacyAcknowledgement } from "./store-reviews.js";

/** A read-only open of a closed WAL-format backup reads a private copy. */
export interface SnapshotSource {
  path: string;
  hash: string;
}

/** Checks the storage directory and files, and freezes a WAL-format backup
 * opened read-only into a temporary copy. Returns the file to open. */
export async function prepareStorageFile(
  root: string,
  readOnly: boolean | undefined,
) {
  const dir = storageDirectory(root, "planning", !readOnly);
  if (!readOnly)
    await mkdir(dir, { mode: 0o700, recursive: false }).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      },
    );
  if ((await realpath(dir)) !== dir)
    throw Error("Architecture storage cannot be a symbolic link");
  if (!readOnly) await chmod(dir, 0o700);
  const file = join(dir, "architecture.sqlite");
  for (const path of [file, file + "-wal", file + "-shm"])
    try {
      const s = await lstat(path);
      if (!s.isFile() || s.isSymbolicLink())
        throw Error("Architecture storage must contain regular files");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  let databaseFile = file,
    snapshotDirectory: string | undefined,
    snapshotSource: SnapshotSource | undefined;
  // Closed WAL-format backups need sidecars even for ordinary read-only opens.
  // Freeze those bytes in our own temporary workspace, never mutate the backup.
  if (readOnly) {
    // Byte 18 of the header names the journal format; only it is read, so
    // opening never holds the database file in memory.
    const header = Buffer.alloc(100);
    const handle = await open(file, "r");
    try {
      await handle.read(header, 0, 100, 0);
    } finally {
      await handle.close();
    }
    if (header[18] !== 2) await recoverHotJournal(file);
    else {
      try {
        if ((await stat(file + "-wal")).size > 0)
          throw Error(
            "Legacy architecture has an active WAL journal. Close its writer and checkpoint it before opening this backup read-only.",
          );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      snapshotDirectory = await mkdtemp(
        join(tmpdir(), "pym-architecture-read-"),
      );
      const copy = join(snapshotDirectory, "snapshot.sqlite");
      try {
        await copyFile(file, copy);
        await chmod(copy, 0o600);
      } catch (error) {
        rmSync(snapshotDirectory, { recursive: true, force: true });
        throw error;
      }
      databaseFile = "file:" + copy + "?immutable=1";
      snapshotSource = {
        path: file,
        hash: await fileHash(file),
      };
    }
  }
  return { file, databaseFile, snapshotDirectory, snapshotSource };
}

/**
 * A writer killed inside a transaction leaves a hot rollback journal, which
 * only a writable connection can roll back; a read-only open then fails with
 * "attempt to write a readonly database" until a writer comes along. When a
 * journal is present, one writable connection reads the schema: SQLite rolls
 * the journal back only if it is hot (no live writer holds its lock), so a
 * running writer's transaction is waited out, never undone. A file this
 * process cannot write is left as it is.
 */
async function recoverHotJournal(file: string) {
  try {
    if ((await stat(file + "-journal")).size === 0) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let db: Database;
  try {
    db = openDatabase(file);
  } catch {
    return;
  }
  try {
    db.prepare("SELECT count(*) FROM sqlite_master").get();
  } catch {
    // Not writable here: the read-only open reports the store's state.
  } finally {
    db.close();
  }
}

/** True when the backup a read-only snapshot was copied from has changed. */
export async function snapshotChanged(source: SnapshotSource | undefined) {
  if (!source) return false;
  try {
    if ((await stat(source.path + "-wal")).size > 0) return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return (await fileHash(source.path)) !== source.hash;
}

/** The planning store layout this version writes. A store with a higher
 * version comes from a newer Pymtheg and is never read or written. */
export const storageVersion = 9;
/** Registers the store's SQL functions and returns the supported storage version. */
export function storedVersionOnOpen(db: Database) {
  db.function("pym_lower", { deterministic: true }, (value) =>
    typeof value === "string" ? value.toLowerCase() : null,
  );
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 0 ||
    version > storageVersion
  )
    throw Error(
      typeof version === "number" && version > storageVersion
        ? `Unsupported architecture storage version ${version}: this planning store was written by a newer Pymtheg, and this one reads versions up to ${storageVersion}. Upgrade Pymtheg to use it; nothing was changed.`
        : "Unsupported architecture storage version",
    );
  return version;
}

/** The journal a writable architecture store uses; set outside any transaction. */
export function prepareJournal(db: Database) {
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
}
/** Creates the tables and upgrades older layouts to storage version 9, in one transaction. */
export function migrateSchema(db: Database, version: number | bigint) {
  beginImmediate(db);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY,label TEXT NOT NULL,created TEXT NOT NULL,source TEXT NOT NULL,index_json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY,text TEXT NOT NULL); CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);",
    );
    if (version === 1) {
      db.exec(
        "INSERT OR IGNORE INTO blobs SELECT hash,text FROM documents; ALTER TABLE documents RENAME TO legacy_documents; CREATE TABLE documents (revision TEXT NOT NULL,path TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(revision,path)); INSERT INTO documents SELECT revision,path,hash FROM legacy_documents; DROP TABLE legacy_documents;",
      );
    } else
      db.exec(
        "CREATE TABLE IF NOT EXISTS documents (revision TEXT NOT NULL,path TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(revision,path));",
      );
    db.exec(
      "CREATE TABLE IF NOT EXISTS authoring_draft (key TEXT PRIMARY KEY,version INTEGER NOT NULL,json TEXT); CREATE TABLE IF NOT EXISTS checkpoints (id TEXT PRIMARY KEY,snapshot TEXT NOT NULL REFERENCES revisions(id),label TEXT NOT NULL,created TEXT NOT NULL,source TEXT NOT NULL);",
    );
    if (Number(version) < 3)
      db.exec(
        "INSERT OR IGNORE INTO checkpoints SELECT id,id,label,created,source FROM revisions;",
      );
    db.exec(
      "CREATE TABLE IF NOT EXISTS checkpoint_log (ordinal INTEGER PRIMARY KEY AUTOINCREMENT, checkpoint TEXT NOT NULL UNIQUE REFERENCES checkpoints(id));",
    );
    if (Number(version) < 4) {
      db.exec(
        "INSERT INTO checkpoint_log(checkpoint) SELECT id FROM checkpoints ORDER BY rowid",
      );
      db.exec(
        "UPDATE revisions SET index_json=json_object('indexVersion',0,'id',id)",
      );
    }
    db.exec(
      "CREATE TABLE IF NOT EXISTS checkpoint_parents (checkpoint TEXT PRIMARY KEY REFERENCES checkpoints(id),parent TEXT REFERENCES checkpoints(id));",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS checkpoint_reviews (checkpoint TEXT NOT NULL REFERENCES checkpoints(id),against TEXT NOT NULL REFERENCES checkpoints(id),PRIMARY KEY(checkpoint,against));",
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS acknowledgement_records (id TEXT PRIMARY KEY,checkpoint TEXT NOT NULL REFERENCES checkpoints(id),against TEXT NOT NULL REFERENCES checkpoints(id),record TEXT NOT NULL);",
    );
    if (Number(version) < 7)
      for (const row of db
        .prepare("SELECT checkpoint,against FROM checkpoint_reviews")
        .all()) {
        const record = legacyAcknowledgement(
          String(row.checkpoint),
          String(row.against),
        );
        db.prepare(
          "INSERT OR IGNORE INTO acknowledgement_records VALUES(?,?,?,?)",
        ).run(
          record.id,
          String(row.checkpoint),
          String(row.against),
          JSON.stringify(record),
        );
      }
    initializeRecordedHistory(db);
    // R1-D: additive shared table for planning-record → code-symbol links.
    db.exec(
      "CREATE TABLE IF NOT EXISTS code_links (id TEXT PRIMARY KEY,key TEXT NOT NULL,body TEXT NOT NULL,removed INTEGER NOT NULL DEFAULT 0);",
    );
    // Version 8: long document texts are stored as chunks (store-blobs.ts).
    const blobColumns = db.prepare("PRAGMA table_info(blobs)").all();
    if (!blobColumns.some((column) => column.name === "parts"))
      db.exec("ALTER TABLE blobs ADD COLUMN parts TEXT");
    db.exec(
      "CREATE TABLE IF NOT EXISTS blob_chunks (hash TEXT PRIMARY KEY,text TEXT NOT NULL);",
    );
    // Version 9: a long recorded change is kept in parts (recorded-history.ts
    // `recorded_change_parts`, made with the history tables above).
    // A store already at version 9 has nothing to write: setting the version
    // again would make every open commit a changed header with a full sync.
    if (Number(version) !== storageVersion)
      db.exec(`PRAGMA user_version=${storageVersion}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** SHA-256 of a file, read a chunk at a time. */
async function fileHash(path: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path))
    digest.update(chunk as Buffer);
  return digest.digest("hex");
}

/**
 * A planning store remembers the project identity it was first written under
 * (`.pymtheg/project.json`). A marker naming another project (a different id
 * after a merge, a copy or a re-init) is refused, so one project's designs
 * are never read or written as another's. True when the store has no
 * identity yet; its first writable open records it (`recordStoreProject`).
 */
export function checkStoreProject(db: Database, project: string): boolean {
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")
    .get();
  const stored = hasMeta
    ? db.prepare("SELECT value FROM meta WHERE key='project'").get()?.value
    : undefined;
  if (stored === undefined) return true;
  if (stored !== project)
    throw Error(
      `The planning store belongs to project ${String(stored)}, but .pymtheg/project.json names project ${project}. Restore the project marker (for example from Git) so the identities match; nothing was changed.`,
    );
  return false;
}
/** Records the project identity in a store that has none, then checks it. */
export function recordStoreProject(db: Database, project: string) {
  beginImmediate(db);
  try {
    db.prepare("INSERT OR IGNORE INTO meta VALUES('project',?)").run(project);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  checkStoreProject(db, project);
}
