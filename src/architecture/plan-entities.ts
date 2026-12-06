// SPDX-License-Identifier: MIT
/** Planning records as architecture entities, one at a time.
 *
 * Entities come from `planEntity` (`plan-entity.ts`), as the index's do.
 * `planningRecordsReader` answers lookups and streams from the
 * planning-record rows when they are current (`plan-rows.ts`), and from the
 * architecture index otherwise, so a caller never needs every record at
 * once. Duplicate IDs follow the index's rule: every definition stays
 * visible under `id@hash(document, pointer)` with `conflictOf` set. */
import type { DatabaseSync as Database } from "node:sqlite";
import { hash } from "../shared/identity.js";
import { planEntity } from "./plan-entity.js";
import { planRowsFresh } from "./plan-rows.js";
import type { ArchitectureEntity, PlanItem } from "./schema.js";
import { readStoreIndex, type ArchitectureStore } from "./store.js";

export interface PlanningRecords {
  /** A record by its entity ID (`plan:R1`, or `plan:R1@…` for a conflict). */
  get(id: string): ArchitectureEntity | undefined;
  /** Records whose title is `title`. */
  byTitle(title: string): ArchitectureEntity[];
  /** Every planning record, in document and position order, optionally only
   * of these kinds. */
  each(kinds?: ReadonlySet<string>): Iterable<ArchitectureEntity>;
}

function fromRows(db: Database): PlanningRecords {
  const duplicates = db.prepare(
    "SELECT COUNT(*) AS n FROM plan_records WHERE id = ?",
  );
  const toEntity = (row: Record<string, unknown>) => {
    const item = JSON.parse(String(row.body)) as PlanItem;
    const entity = planEntity(item, String(row.document), Number(row.position));
    if (Number(duplicates.get(item.id)?.n ?? 0) > 1) {
      entity.conflictOf = entity.id;
      entity.id =
        entity.id +
        "@" +
        hash(JSON.stringify([entity.document, entity.pointer]));
    }
    return entity;
  };
  const byId = db.prepare(
    "SELECT document, position, body FROM plan_records WHERE id = ? ORDER BY document, position",
  );
  const byTitle = db.prepare(
    "SELECT document, position, body FROM plan_records WHERE title = ? ORDER BY document, position",
  );
  return {
    get: (id) => {
      const bare = id.replace(/^plan:/, "");
      const at = bare.indexOf("@");
      const rows = byId.all(at < 0 ? bare : bare.slice(0, at)).map(toEntity);
      return rows.find((e) => e.id === id);
    },
    byTitle: (title) => byTitle.all(title).map(toEntity),
    each: function* (kinds) {
      const sql = kinds?.size
        ? `SELECT document, position, body FROM plan_records WHERE kind IN (${[...kinds].map(() => "?").join(", ")}) ORDER BY document, position`
        : "SELECT document, position, body FROM plan_records ORDER BY document, position";
      for (const row of db.prepare(sql).iterate(...(kinds ? [...kinds] : [])))
        yield toEntity(row);
    },
  };
}

function fromEntities(
  entities: readonly ArchitectureEntity[],
): PlanningRecords {
  const planning = entities.filter((e) => e.planning);
  return {
    get: (id) => planning.find((e) => e.id === id),
    byTitle: (title) => planning.filter((e) => e.key === title),
    each: (kinds) =>
      kinds?.size ? planning.filter((e) => kinds.has(e.kind)) : planning,
  };
}

/** Planning records from the rows when they are current, else from the
 * architecture index (read only then); none without a store. */
export function planningRecordsReader(
  store: ArchitectureStore | null,
): PlanningRecords {
  if (!store) return fromEntities([]);
  if (planRowsFresh(store.db)) return fromRows(store.db);
  return fromEntities(readStoreIndex(store)?.entities ?? []);
}
