// SPDX-License-Identifier: MIT
/** A save writes the records it changed in one transaction, so in the history
 * they are numbered in one run, and later saves have higher numbers. All here
 * is found by halving: a few lookups, however many records there are. */
import type { DatabaseSync as Database } from "node:sqlite";

export interface SaveRun {
  save: string;
  begin: number;
  end: number;
}
export const hasRecordHistory = (db: Database) =>
  !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
    .get();

export function saveRuns(db: Database) {
  const upTo = db.prepare(
    "SELECT seq, checkpoint FROM plan_record_history WHERE seq <= ? ORDER BY seq DESC LIMIT 1",
  );
  const ordinalOf = db.prepare(
    "SELECT ordinal FROM checkpoint_log WHERE checkpoint = ?",
  );
  /** The run that holds the last change up to a number, and all before it of
   * its save. */
  const runAt = (number: number): SaveRun | undefined => {
    const last = upTo.get(number);
    if (!last) return undefined;
    let before = 0,
      begin = Number(last.seq);
    while (begin - before > 1) {
      const middle = Math.floor((before + begin) / 2),
        row = upTo.get(middle);
      if (row && row.checkpoint === last.checkpoint) begin = Number(row.seq);
      else before = middle;
    }
    return { save: String(last.checkpoint), begin, end: Number(last.seq) };
  };
  /** The number after which the changes of a save and of all later ones are, by
   * the save's number in the log. */
  const before = (ordinal: number): number => {
    let low = 0,
      high = Number(upTo.get(Number.MAX_SAFE_INTEGER)?.seq ?? 0);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2),
        row = upTo.get(middle),
        save = row && ordinalOf.get(row.checkpoint!)?.ordinal;
      if (Number(save ?? 0) < ordinal) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  return { runAt, before };
}
