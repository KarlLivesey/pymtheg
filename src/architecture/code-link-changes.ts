// SPDX-License-Identifier: MIT
/** A count of the code link rows written: triggers on `code_links` add one
 * for each row inserted, changed or removed, in the transaction that writes
 * it, whatever version of Pymtheg writes it (they are in the schema). Two
 * equal counts read from one store mean its code links did not change in
 * between, which an answer carried across a save relies on
 * (plan-status-carry.ts). */
import type { DatabaseSync as Database } from "node:sqlite";
import { beginImmediate } from "../storage/write-lock.js";

const counted = "code_link_changes";
const events = ["insert", "update", "delete"] as const;
const triggerName = (event: string) => `${counted}_${event}`;

/** The count, or null on a store that does not keep it (made before it, or
 * read-only since). */
export function codeLinkChanges(db: Database): number | null {
  const found = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (SELECT value FROM json_each(?))",
      )
      .get(JSON.stringify(events.map(triggerName)))?.n ?? 0,
  );
  if (found !== events.length) return null;
  const row = db.prepare(`SELECT n FROM ${counted} WHERE id = 1`).get();
  return row ? Number(row.n) : null;
}

/** Starts the count on a writable store, in its own write transaction
 * (under `withWriteLock`); nothing is done where it is kept already. */
export function countCodeLinkChanges(db: Database) {
  beginImmediate(db);
  try {
    if (codeLinkChanges(db) === null) {
      db.exec(
        `CREATE TABLE IF NOT EXISTS ${counted} (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL);` +
          `INSERT OR IGNORE INTO ${counted} VALUES (1, 0);` +
          events
            .map(
              (event) =>
                `CREATE TRIGGER IF NOT EXISTS ${triggerName(event)} AFTER ${event.toUpperCase()} ON code_links BEGIN UPDATE ${counted} SET n = n + 1; END;`,
            )
            .join(""),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
