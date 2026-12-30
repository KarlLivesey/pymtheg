// SPDX-License-Identifier: MIT
/** On which version of the plan each one was saved, as it was recorded then.
 * What was saved before it in the log says nothing of that: an imported branch
 * stands there too, and old saves have no word of it. */
import type { DatabaseSync as Database } from "node:sqlite";

export function savedOn(db: Database) {
  const isRecorded = !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'checkpoint_parents'",
    )
    .get();
  if (!isRecorded)
    return {
      before: () => undefined,
      cameFrom: () => false,
      isOfCurrent: () => false,
    } as const;
  // One that was taken out of the history is not there to be shown.
  const parent = db.prepare(
      "SELECT p.parent FROM checkpoint_parents AS p JOIN checkpoint_log AS l ON l.checkpoint = p.parent WHERE p.checkpoint = ?",
    ),
    inLine = db.prepare(
      `WITH RECURSIVE line(id) AS (
        SELECT ?1
        UNION SELECT p.parent FROM line JOIN checkpoint_parents AS p ON p.checkpoint = line.id
        WHERE line.id <> ?2 AND p.parent IS NOT NULL
      ) SELECT 1 FROM line WHERE id = ?2`,
    );
  const cameFrom = (version: string, save: string) =>
    !!inLine.get(version, save);
  return {
    /** The version that a save changed; none where that is not known. */
    before: (save: string): string | undefined => {
      const found = parent.get(save)?.parent;
      return typeof found === "string" ? found : undefined;
    },
    /** Whether a version was saved on this one or on one after it. */
    cameFrom,
    /** Whether the plan of today was. */
    isOfCurrent: (save: string) =>
      cameFrom(
        String(
          db.prepare("SELECT value FROM meta WHERE key = 'active'").get()
            ?.value,
        ),
        save,
      ),
  };
}
