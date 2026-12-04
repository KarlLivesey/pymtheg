// SPDX-License-Identifier: MIT
/** Storage version, checkpoint-to-snapshot lookup and byte accounting of the
 * planning database. */
import type { DatabaseSync as Database } from "node:sqlite";
import { hash } from "../shared/identity.js";
import { recordedHistoryBytes } from "../storage/recorded-history.js";
import type { ArchitectureDocument } from "./model.js";

export const checkpointStorageBytes = (
  label: string,
  source: string,
  created: string,
  id: string,
  snapshot: string,
) =>
  Buffer.byteLength(label + source + created + id + snapshot) +
  Buffer.byteLength(id) +
  8;

/** The open database's layout version; `fallback` when it cannot be read. */
export function storedVersion(db: Database, fallback: number) {
  return Number(
    db.prepare("PRAGMA user_version").get()?.user_version ?? fallback,
  );
}

/** The document snapshot a checkpoint records; before version 3 they were one. */
export function snapshotId(
  db: Database,
  version: number,
  id: string,
): string | null {
  if (version < 3) return id;
  const value = db
    .prepare("SELECT snapshot FROM checkpoints WHERE id=?")
    .get(id)?.snapshot;
  return typeof value === "string" ? value : null;
}

/** Bytes counted against the retained-content quota. */
export function retainedBytes(db: Database, version: number) {
  return (
    recordedHistoryBytes(db) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(CAST(text AS BLOB))),0) AS n FROM blobs",
        )
        .get()?.n ?? 0,
    ) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(CAST(index_json AS BLOB))),0) AS n FROM revisions",
        )
        .get()?.n ?? 0,
    ) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(CAST(label AS BLOB))+length(CAST(source AS BLOB))+length(created)+length(id)+length(snapshot)),0) AS n FROM checkpoints",
        )
        .get()?.n ?? 0,
    ) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(checkpoint)+8),0) AS n FROM checkpoint_log",
        )
        .get()?.n ?? 0,
    ) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(checkpoint)+length(against)),0) AS n FROM checkpoint_reviews",
        )
        .get()?.n ?? 0,
    ) +
    Number(
      db
        .prepare(
          "SELECT coalesce(sum(length(checkpoint)+coalesce(length(parent),0)),0) AS n FROM checkpoint_parents",
        )
        .get()?.n ?? 0,
    ) +
    (version >= 7
      ? Number(
          db
            .prepare(
              "SELECT coalesce(sum(length(CAST(record AS BLOB))+length(id)+length(checkpoint)+length(against)),0) AS n FROM acknowledgement_records",
            )
            .get()?.n ?? 0,
        )
      : 0)
  );
}

/** Read-only byte accounting using the same blob identity as save. */
export function contentStorage(
  db: Database,
  documents: readonly ArchitectureDocument[],
) {
  const exists = db.prepare("SELECT hash FROM blobs WHERE hash=?");
  const unique = new Map(documents.map((d) => [hash(d.text), d.text]));
  let newBytes = 0,
    reusedBytes = 0,
    newParts = 0,
    reusedParts = 0;
  for (const [key, text] of unique) {
    const bytes = Buffer.byteLength(text);
    if (exists.get(key)) {
      reusedBytes += bytes;
      reusedParts++;
    } else {
      newBytes += bytes;
      newParts++;
    }
  }
  return { newBytes, reusedBytes, newParts, reusedParts };
}

export function storageStats(db: Database, version: number) {
  const legacy = version === 1;
  return {
    revisions: Number(
      db
        .prepare(
          version >= 3
            ? "SELECT count(*) AS n FROM checkpoints"
            : "SELECT count(*) AS n FROM revisions",
        )
        .get()?.n ?? 0,
    ),
    snapshots: Number(
      db.prepare("SELECT count(*) AS n FROM revisions").get()?.n ?? 0,
    ),
    uniqueDocuments: Number(
      db
        .prepare(
          legacy
            ? "SELECT count(DISTINCT hash) AS n FROM documents"
            : "SELECT count(*) AS n FROM blobs",
        )
        .get()?.n ?? 0,
    ),
    uniqueBytes: Number(
      db
        .prepare(
          legacy
            ? "SELECT coalesce(sum(length(CAST(text AS BLOB))),0) AS n FROM (SELECT hash,text FROM documents GROUP BY hash)"
            : "SELECT coalesce(sum(length(CAST(text AS BLOB))),0) AS n FROM blobs",
        )
        .get()?.n ?? 0,
    ),
  };
}
