// SPDX-License-Identifier: MIT
// Which records the code and the plan have come apart for, as the checks left
// it in `temp.trouble` (plan-standing.ts). Whoever tells how records stand adds
// it from here: a state alone calls them built.
import type { DatabaseSync as Database } from "node:sqlite";

/** Beside a record, by the ID that it has in the catalogue (`plan:R1`). */
export const joinDrift = (id: string) =>
  `LEFT JOIN temp.trouble AS t ON t.id = ${id} AND t.drift = 1`;
export const driftColumn = "t.id IS NOT NULL AS drift";

/** Those of `ids` (`plan:R1`) that have come apart. */
export const driftAmong = (db: Database, ids: readonly string[]) =>
  new Set(
    db
      .prepare(
        "SELECT id FROM temp.trouble WHERE drift = 1 AND id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(ids))
      .map(({ id }) => String(id)),
  );
