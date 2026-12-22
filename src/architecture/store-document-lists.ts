// SPDX-License-Identifier: MIT
/**
 * Which documents each snapshot holds. From storage version 11 a snapshot
 * names a full list of paths and text hashes, which many snapshots share, and
 * a list of what it changes in it. A small edit stores the rows it changed,
 * not one row per document. The view `documents` joins the two, so a reader
 * sees one row per document of a revision, as the table of that name held
 * before. A read follows at most these two lists, never a chain.
 */
import type { DatabaseSync as Database } from "node:sqlite";

/** Snapshots name their documents through lists (version 11). */
export const listedDocuments = (version: number) => version >= 11;

/** In a list of changes, a null hash is a document the snapshot leaves out. */
const tables = `
  CREATE TABLE IF NOT EXISTS document_list_rows (list INTEGER NOT NULL,path TEXT NOT NULL,hash TEXT,PRIMARY KEY(list,path)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS document_lists (revision TEXT PRIMARY KEY,base INTEGER,changes INTEGER) WITHOUT ROWID;
  CREATE VIEW IF NOT EXISTS documents AS
    SELECT s.revision,c.path,c.hash FROM document_lists s JOIN document_list_rows c ON c.list=s.changes WHERE c.hash IS NOT NULL
    UNION ALL
    SELECT s.revision,b.path,b.hash FROM document_lists s JOIN document_list_rows b ON b.list=s.base
      WHERE NOT EXISTS (SELECT 1 FROM document_list_rows c WHERE c.list=s.changes AND c.path=b.path);`;

/** The lists that the snapshots matching `where` name, as SQL. */
export const listsNamedBy = (where: string, schema = "main") =>
  `SELECT base FROM ${schema}.document_lists WHERE base IS NOT NULL AND ${where}
   UNION SELECT changes FROM ${schema}.document_lists WHERE changes IS NOT NULL AND ${where}`;

type DocumentHash = { path: string; hash: string };

/**
 * Returns a function that stores one new snapshot's documents, each as its
 * changes to the full list the one before it used (first, that of `near`).
 *
 * If every save changes another document, the changes since a full list of n
 * rows grow by one row a save. Starting a new full list once they pass
 * √(2n) costs the least in total: at most that many rows a save, and a full
 * list no more often than that. Edits to the same few documents never need
 * one.
 */
export function snapshotDocumentWriter(db: Database, near: string | null) {
  const put = db.prepare("INSERT INTO document_list_rows VALUES(?,?,?)");
  const name = db.prepare("INSERT INTO document_lists VALUES(?,?,?)");
  const last = db.prepare("SELECT max(list) AS n FROM document_list_rows");
  const store = (rows: Iterable<[string, string | null]>) => {
    const list = Number(last.get()!.n ?? 0) + 1;
    for (const [path, hash] of rows) put.run(list, path, hash);
    return list;
  };
  const list =
    near === null
      ? undefined
      : db.prepare("SELECT base FROM document_lists WHERE revision=?").get(near)
          ?.base;
  let base =
    typeof list === "number"
      ? {
          list,
          hashes: new Map(
            db
              .prepare("SELECT path,hash FROM document_list_rows WHERE list=?")
              .all(list)
              .map((r) => [String(r.path), String(r.hash)] as const),
          ),
        }
      : null;
  return (revision: string, documents: readonly DocumentHash[]) => {
    const hashes = new Map(documents.map((d) => [d.path, d.hash]));
    if (base) {
      const changes: [string, string | null][] = [];
      for (const [path, hash] of hashes)
        if (base.hashes.get(path) !== hash) changes.push([path, hash]);
      for (const path of base.hashes.keys())
        if (!hashes.has(path)) changes.push([path, null]);
      if (changes.length ** 2 <= 2 * hashes.size) {
        name.run(revision, base.list, changes.length ? store(changes) : null);
        return;
      }
    }
    // Lists are numbered by their rows, so an empty one has no number.
    base = hashes.size ? { list: store(hashes), hashes } : null;
    name.run(revision, base?.list ?? null, null);
  };
}

/** Makes the lists, moving in the rows of an older store's table. */
export function migrateDocumentLists(db: Database) {
  const older = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'",
    )
    .get();
  if (!older) {
    db.exec(tables);
    return;
  }
  db.exec("ALTER TABLE documents RENAME TO older_documents");
  db.exec(tables);
  copyDocumentLists(db, "main", "older_documents");
  db.exec("DROP TABLE older_documents");
}

/** Lists every snapshot of an older layout's `table`, one at a time, in the
 * order they were saved, so each is near the one before it. */
export function copyDocumentLists(db: Database, schema: string, table: string) {
  const write = snapshotDocumentWriter(db, null);
  const rows = db.prepare(
    `SELECT path,hash FROM ${schema}.${table} WHERE revision=?`,
  );
  for (const { id } of db
    .prepare(
      `SELECT r.id FROM ${schema}.revisions r LEFT JOIN
        (SELECT c.snapshot,min(l.ordinal) AS saved FROM ${schema}.checkpoint_log l
          JOIN ${schema}.checkpoints c ON c.id=l.checkpoint GROUP BY c.snapshot) o
        ON o.snapshot=r.id ORDER BY o.saved,r.id`,
    )
    .all())
    write(
      String(id),
      rows
        .all(String(id))
        .map((r) => ({ path: String(r.path), hash: String(r.hash) })),
    );
}
