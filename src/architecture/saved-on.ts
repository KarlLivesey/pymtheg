// SPDX-License-Identifier: MIT
/** On which version of the plan each one was saved, as it was recorded then.
 * What was saved before it in the log says nothing of that: an imported branch
 * stands there too, and old saves have no word of it. */
import type { DatabaseSync as Database } from "node:sqlite";

const isRecorded = (db: Database) =>
  !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'checkpoint_parents'",
    )
    .get();

/** The version that a save changed; none where that is not known. */
export function savedOn(db: Database): (save: string) => string | undefined {
  if (!isRecorded(db)) return () => undefined;
  // One that was taken out of the history is not there to be shown.
  const parent = db.prepare(
    "SELECT p.parent FROM checkpoint_parents AS p JOIN checkpoint_log AS l ON l.checkpoint = p.parent WHERE p.checkpoint = ?",
  );
  return (save) => {
    const found = parent.get(save)?.parent;
    return typeof found === "string" ? found : undefined;
  };
}

/** The versions that the plan of today came from, itself with them. */
export interface PlanLine {
  has: (save: string) => boolean;
  /** Their numbers in the log, the first one first. */
  ordinals: readonly number[];
  /** The first of them where what it was saved on is not known, was taken out,
   * or came back by an import later than itself: of what is before it in the
   * log it cannot be said whose it is. None where the line begins with the
   * plan's first save. */
  goesOnBefore: number | undefined;
}
const activeOf = (db: Database) =>
  db.prepare("SELECT value FROM meta WHERE key = 'active'").get()?.value ??
  null;
export function planLine(db: Database): PlanLine {
  const rows = isRecorded(db)
    ? db
        .prepare(
          `WITH RECURSIVE line(id) AS (
            SELECT value FROM meta WHERE key = 'active'
            UNION SELECT p.parent FROM line JOIN checkpoint_parents AS p ON p.checkpoint = line.id
            WHERE p.parent IS NOT NULL
          ) SELECT line.id, l.ordinal, p.parent, p.checkpoint IS NOT NULL AS recorded FROM line
          LEFT JOIN checkpoint_log AS l ON l.checkpoint = line.id
          LEFT JOIN checkpoint_parents AS p ON p.checkpoint = line.id`,
        )
        .all()
    : [];
  const left = new Map(rows.map((row) => [row.id, row])),
    ids = new Set<string>(),
    ordinals: number[] = [];
  let isWhole = rows.length > 0;
  // From the last one back, as each was saved on the one before it.
  for (let row = left.get(activeOf(db)); row; row = left.get(row.parent)) {
    left.delete(row.id);
    if (row.ordinal === null || !row.recorded) isWhole = false;
    if (row.ordinal === null) continue;
    const ordinal = Number(row.ordinal);
    if (ordinal > (ordinals.at(-1) ?? Infinity)) {
      isWhole = false;
      break;
    }
    ids.add(String(row.id));
    ordinals.push(ordinal);
  }
  ordinals.reverse();
  return {
    has: (save) => ids.has(save),
    ordinals,
    goesOnBefore: isWhole ? undefined : (ordinals[0] ?? Infinity),
  };
}
