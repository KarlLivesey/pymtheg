// SPDX-License-Identifier: MIT
/** Which saves came with an imported history: what they say of who made them
 * was said in another checkout. Kept as the ranges of the log an import wrote,
 * in the store alone, never exported. */
import type { DatabaseSync as Database } from "node:sqlite";
import { z } from "zod";

const key = "imported-saves";
const rangesSchema = z.array(z.tuple([z.number(), z.number()]));

/** By the numbers of the log, both ends with them. */
export function importedRanges(db: Database): z.infer<typeof rangesSchema> {
  const value = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return value ? rangesSchema.parse(JSON.parse(String(value.value))) : [];
}

/** Whether the save of a log number was imported. */
export function importedSaves(db: Database): (ordinal: number) => boolean {
  const all = importedRanges(db);
  return (ordinal) =>
    all.some(([from, to]) => from <= ordinal && ordinal <= to);
}

/** The log's last number: what an import writes comes after it. */
export const lastSave = (db: Database): number =>
  Number(db.prepare("SELECT max(ordinal) AS n FROM checkpoint_log").get()!.n);

/** Notes, in the import's own transaction, that every save after `last` is
 * its. */
export function noteImported(db: Database, last: number) {
  const now = lastSave(db);
  if (now > last)
    db.prepare(
      "INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run(key, JSON.stringify([...importedRanges(db), [last + 1, now]]));
}
