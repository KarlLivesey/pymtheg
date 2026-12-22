// SPDX-License-Identifier: MIT
/** A mark of the code link rows written: triggers on `code_links` set a
 * fresh random mark for each row inserted, changed or removed, in the
 * transaction that writes it, whatever version of Pymtheg writes it (they
 * are in the schema). Two equal marks read from one store mean its code
 * links did not change in between, which an answer carried across a save
 * relies on (plan-status-carry.ts); a store copied or restored over it
 * carries a mark of its own, never one that matches by chance. */
import type { DatabaseSync as Database } from "node:sqlite";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";

const marked = "code_link_mark";
const events = ["insert", "update", "delete"] as const;
const triggerName = (event: string) => `${marked}_${event}`;
const fresh = "lower(hex(randomblob(16)))";

/** The mark, or null on a store that does not keep it (made before it, or
 * read-only since). */
export function codeLinkMark(db: Database): string | null {
  const found = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (SELECT value FROM json_each(?))",
      )
      .get(JSON.stringify(events.map(triggerName)))?.n ?? 0,
  );
  if (found !== events.length) return null;
  const row = db.prepare(`SELECT mark FROM ${marked} WHERE id = 1`).get();
  return typeof row?.mark === "string" ? row.mark : null;
}

/** Starts the mark on a writable store, in its own write transaction
 * (under `withWriteLock`); nothing is done where it is kept already. */
export function markCodeLinkChanges(db: Database) {
  beginImmediate(db);
  try {
    if (codeLinkMark(db) === null) {
      db.exec(
        `CREATE TABLE IF NOT EXISTS ${marked} (id INTEGER PRIMARY KEY CHECK (id = 1), mark TEXT NOT NULL);` +
          `INSERT INTO ${marked} VALUES (1, ${fresh}) ON CONFLICT (id) DO UPDATE SET mark = excluded.mark;` +
          events
            .map(
              (event) =>
                `CREATE TRIGGER IF NOT EXISTS ${triggerName(event)} AFTER ${event.toUpperCase()} ON code_links BEGIN UPDATE ${marked} SET mark = ${fresh}; END;`,
            )
            .join(""),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    throw rolledBack(db, error);
  }
}
