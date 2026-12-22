// SPDX-License-Identifier: MIT
/** Storage version, checkpoint-to-snapshot lookup and byte accounting of the
 * planning database. */
import fs from "node:fs";
import type { DatabaseSync as Database } from "node:sqlite";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import { hash } from "../shared/identity.js";
import type { ArchitectureDocument } from "./model.js";
import { listedDocuments } from "./store-document-lists.js";
import { blobBytes, blobCost, chunkedStorage } from "./store-blobs.js";

/** Growth budget on the file system that actually holds the store. Leave
 * 1% of the volume (up to 512 MiB) for journals and other writers. This
 * is headroom for a logical change, not a promise of physical allocation. */
export function historyHeadroom(path: string): number {
  const { bavail, blocks, bsize } = fs.statfsSync(path, { bigint: true });
  const reserve = (blocks * bsize) / 100n;
  const ceiling = 512n * 1024n * 1024n;
  const free = bavail * bsize - (reserve < ceiling ? reserve : ceiling);
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Number(free)));
}

/** The journal, database pages and other writers can consume space while
 * a transaction runs. Check again before committing. */
export function checkHistorySpace(db: Database) {
  if (!historyHeadroom(db.location()!))
    throw Error(
      "Insufficient disk space for design history. Free space on the project volume and retry. Existing revisions were preserved.",
    );
}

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

/** What retained history counts: each table with the bytes one
 * of its rows counts, as SQL over the row `r` (its columns `r.x`), for
 * storage `version`. The full sum and the kept total's triggers are both
 * made from this one list, so they count alike. */
function countedTables(
  version: number,
): readonly (readonly [table: string, bytes: (r: string) => string])[] {
  return [
    [
      "shared_record_lineage",
      (r) =>
        `length(CAST(${r}.id||${r}.kind||${r}.key||coalesce(${r}.previous,'') AS BLOB))`,
    ],
    ["recorded_changes", (r) => `length(CAST(${r}.body AS BLOB))`],
    ["recorded_change_parts", (r) => `length(CAST(${r}.text AS BLOB))`],
    [
      "shared_record_ids",
      (r) =>
        `length(CAST(${r}.kind||${r}.key||${r}.id||coalesce(${r}.hash,'') AS BLOB))`,
    ],
    [
      "blobs",
      (r) =>
        chunkedStorage(version)
          ? `length(CAST(${r}.text AS BLOB))+coalesce(length(${r}.parts),0)`
          : `length(CAST(${r}.text AS BLOB))`,
    ],
    ...(chunkedStorage(version)
      ? ([
          [
            "blob_chunks",
            (r: string) => `length(CAST(${r}.text AS BLOB))+length(${r}.hash)`,
          ],
        ] as const)
      : []),
    ...(listedDocuments(version)
      ? ([
          [
            "document_list_rows",
            (r: string) =>
              `length(CAST(${r}.path AS BLOB))+coalesce(length(${r}.hash),0)+8`,
          ],
          ["document_lists", (r: string) => `length(${r}.revision)+16`],
        ] as const)
      : version >= 10
        ? ([
            [
              "documents",
              (r: string) =>
                `length(CAST(${r}.path AS BLOB))+length(${r}.hash)+length(${r}.revision)`,
            ],
          ] as const)
        : []),
    ...(version >= 10
      ? ([
          [
            "plan_record_history",
            (r: string) =>
              `length(${r}.checkpoint)+length(CAST(${r}.document||${r}.id||${r}.change AS BLOB))+coalesce(length(CAST(${r}.body AS BLOB)),0)`,
          ],
        ] as const)
      : []),
    ["revisions", (r) => `length(CAST(${r}.index_json AS BLOB))`],
    [
      "checkpoints",
      (r) =>
        `length(CAST(${r}.label AS BLOB))+length(CAST(${r}.source AS BLOB))+length(${r}.created)+length(${r}.id)+length(${r}.snapshot)`,
    ],
    ["checkpoint_log", (r) => `length(${r}.checkpoint)+8`],
    [
      "checkpoint_reviews",
      (r) => `length(${r}.checkpoint)+length(${r}.against)`,
    ],
    [
      "checkpoint_parents",
      (r) => `length(${r}.checkpoint)+coalesce(length(${r}.parent),0)`,
    ],
    ...(version >= 7
      ? ([
          [
            "acknowledgement_records",
            (r: string) =>
              `length(CAST(${r}.record AS BLOB))+length(${r}.id)+length(${r}.checkpoint)+length(${r}.against)`,
          ],
        ] as const)
      : []),
  ];
}
/** Every table any version counts, whose triggers a version change drops. */
const everyCounted = () => countedTables(Infinity).map(([table]) => table);

const keptTable = "retained_total";

/** Check the schema once per read. A later read may see newly added tables
 * that do not yet have accounting triggers. */
export function historyTables(db: Database, version: number) {
  const counted = countedTables(version);
  const names = [keptTable, ...counted.map(([table]) => table)];
  const present = new Set(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(names))
      .map((row) => row.name),
  );
  return {
    kept: present.has(keptTable),
    tables: counted.filter(([table]) => present.has(table)),
  };
}

/** Logical bytes retained by this store: the kept total
 * (`keepRetainedBytes`) where it holds, else summed. */
export function retainedBytes(db: Database, version: number) {
  return keptRetainedBytes(db, version) ?? summedRetainedBytes(db, version);
}

/** The quota's bytes summed over every counted table that exists. */
export function summedRetainedBytes(db: Database, version: number) {
  let total = 0;
  for (const [table, bytes] of historyTables(db, version).tables)
    total += Number(
      db
        .prepare(`SELECT coalesce(sum(${bytes(table)}),0) AS n FROM ${table}`)
        .get()?.n ?? 0,
    );
  return total;
}

const events = ["insert", "delete", "update"] as const;
const triggerName = (table: string, event: (typeof events)[number]) =>
  `retained_${table}_${event}`;

/** The kept total, while it is kept for `version` and every counted table
 * that exists has its triggers (a table made since, or a trigger dropped,
 * is summed again until the next writable open keeps it); else undefined. */
export function keptRetainedBytes(
  db: Database,
  version: number,
): number | undefined {
  const { kept, tables } = historyTables(db, version);
  if (!kept) return undefined;
  const row = db
    .prepare(`SELECT bytes, version FROM ${keptTable} WHERE id = 1`)
    .get();
  if (!row || Number(row.version) !== version) return undefined;
  const wanted = tables.flatMap(([table]) =>
    events.map((event) => triggerName(table, event)),
  );
  const found = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (SELECT value FROM json_each(?))",
      )
      .get(JSON.stringify(wanted))?.n ?? 0,
  );
  return found === wanted.length ? Number(row.bytes) : undefined;
}

/**
 * Keeps the quota's bytes on a writable store, in one write transaction
 * (under `withWriteLock`): a trigger on every counted table adds and subtracts each
 * row's bytes as it is inserted, updated or deleted, in the transaction
 * that writes it (whatever version of Pymtheg writes it: they are in the
 * schema), and the total is summed once here. So it stays the sum, a crash
 * included. Nothing is done while it is kept already.
 */
export function keepRetainedBytes(db: Database, version: number) {
  beginImmediate(db);
  try {
    keep(db, version);
    db.exec("COMMIT");
  } catch (error) {
    throw rolledBack(db, error);
  }
}
function keep(db: Database, version: number) {
  // Kept meanwhile by another writer: nothing to do.
  if (keptRetainedBytes(db, version) !== undefined) return;
  db.exec(
    `CREATE TABLE IF NOT EXISTS ${keptTable} (id INTEGER PRIMARY KEY CHECK (id = 1), bytes INTEGER NOT NULL, version INTEGER NOT NULL)`,
  );
  // A version's count replaces another's whole.
  for (const table of everyCounted())
    for (const event of events)
      db.exec(`DROP TRIGGER IF EXISTS ${triggerName(table, event)}`);
  for (const [table, bytes] of historyTables(db, version).tables) {
    const add = (r: string) => `coalesce(${bytes(r)},0)`;
    db.exec(
      `CREATE TRIGGER ${triggerName(table, "insert")} AFTER INSERT ON ${table} BEGIN UPDATE ${keptTable} SET bytes = bytes + ${add("NEW")}; END;` +
        `CREATE TRIGGER ${triggerName(table, "delete")} AFTER DELETE ON ${table} BEGIN UPDATE ${keptTable} SET bytes = bytes - ${add("OLD")}; END;` +
        `CREATE TRIGGER ${triggerName(table, "update")} AFTER UPDATE ON ${table} BEGIN UPDATE ${keptTable} SET bytes = bytes + ${add("NEW")} - ${add("OLD")}; END;`,
    );
  }
  db.prepare(
    `INSERT INTO ${keptTable} (id, bytes, version) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET bytes = excluded.bytes, version = excluded.version`,
  ).run(summedRetainedBytes(db, version), version);
}

/** Read-only byte accounting using the same blob identity as save. */
export function contentStorage(
  db: Database,
  version: number,
  documents: readonly ArchitectureDocument[],
) {
  const exists = db.prepare("SELECT hash FROM blobs WHERE hash=?");
  const unique = new Map(documents.map((d) => [hash(d.text), d.text]));
  let newBytes = 0,
    reusedBytes = 0,
    newParts = 0,
    reusedParts = 0;
  for (const [key, text] of unique) {
    if (exists.get(key)) {
      reusedBytes += Buffer.byteLength(text);
      reusedParts++;
    } else {
      newBytes += blobCost(db, version, text);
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
    uniqueBytes: legacy
      ? Number(
          db
            .prepare(
              "SELECT coalesce(sum(length(CAST(text AS BLOB))),0) AS n FROM (SELECT hash,text FROM documents GROUP BY hash)",
            )
            .get()?.n ?? 0,
        )
      : blobBytes(db, version),
  };
}
