// SPDX-License-Identifier: MIT
/**
 * Up to 0.9.11 a tool's message was stored as it came, and could name an
 * address with its login (tool-message.ts). This release's first complete
 * index replaces those rows, but SQLite leaves their bytes in the file: it
 * is written anew, once.
 */
import { statfsSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../../storage/local.js";

const mark = (value: string) =>
  `INSERT OR REPLACE INTO graph_meta VALUES ('messages-cleaned','${value}')`;
/** For a store that never held such a message. */
export const CLEAN_MARK = mark("yes");
/** Written anew; its write-ahead log can still hold what it was before. */
const REWRITTEN = mark("rewritten");

const marked = (db: DatabaseSync) =>
  db.prepare("SELECT value FROM graph_meta WHERE key='messages-cleaned'").get()
    ?.value;
export const holdsOldMessages = ({ db }: { db: DatabaseSync }): boolean =>
  marked(db) !== "yes";

/**
 * Writes the store at `path` anew, if that is not done yet. For a complete
 * graph of this release, once the caller's own connection is closed. It
 * waits for nobody and never fails an index: while another process writes,
 * or without room for a copy, it is left to the next index or sync.
 */
export function forgetOldMessages(path: string): void {
  let db: DatabaseSync | undefined;
  try {
    db = openDatabase(path);
    db.exec("PRAGMA busy_timeout=0");
    if (marked(db) === undefined) {
      // The copy, and the log it is written back through.
      const { bavail, bsize } = statfsSync(path);
      if (bavail * bsize < 2.5 * statSync(path).size) return;
      db.exec("VACUUM");
      db.exec(REWRITTEN);
    }
    // Busy while another connection still reads the state before.
    const log = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (!log?.busy) db.exec(CLEAN_MARK);
  } catch {
    // Left to the next one.
  } finally {
    db?.close();
  }
}
