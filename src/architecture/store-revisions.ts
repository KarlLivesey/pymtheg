// SPDX-License-Identifier: MIT
/** Revisions and separate branches read a page at a time from the store. */
import type { DatabaseSync as Database } from "node:sqlite";
import { branchReview } from "./branches.js";
import { revisionSchema } from "./schema.js";
import {
  acknowledgementSchema,
  type Acknowledgement,
} from "./acknowledgements.js";

export function listRevisions(
  db: Database,
  version: number,
  includeRecords = true,
) {
  const rows = db
    .prepare(
      version >= 5
        ? "SELECT c.id,c.label,c.created,c.source,c.snapshot AS snapshotHash,p.checkpoint AS lineageKnown,p.parent AS parentId FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id LEFT JOIN checkpoint_parents p ON p.checkpoint=c.id ORDER BY l.ordinal DESC"
        : version >= 4
          ? "SELECT c.id,c.label,c.created,c.source,c.snapshot AS snapshotHash FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id ORDER BY l.ordinal DESC"
          : version >= 3
            ? "SELECT id,label,created,source,snapshot AS snapshotHash FROM checkpoints ORDER BY rowid DESC"
            : "SELECT id,label,created,source,id AS snapshotHash FROM revisions ORDER BY created DESC,id",
    )
    .all();
  const reviews = new Map<string, string[]>();
  if (version >= 6)
    for (const row of db
      .prepare(
        "SELECT checkpoint,against FROM checkpoint_reviews ORDER BY checkpoint,against",
      )
      .all()) {
      const list = reviews.get(String(row.checkpoint)) ?? [];
      list.push(String(row.against));
      reviews.set(String(row.checkpoint), list);
    }
  const records = new Map<string, Acknowledgement[]>();
  if (version >= 7 && includeRecords)
    for (const row of db
      .prepare(
        "SELECT checkpoint,record FROM acknowledgement_records ORDER BY id",
      )
      .all()) {
      const list = records.get(String(row.checkpoint)) ?? [];
      list.push(acknowledgementSchema.parse(JSON.parse(String(row.record))));
      records.set(String(row.checkpoint), list);
    }
  const recordCounts = new Map<string, number>();
  if (version >= 7 && !includeRecords)
    for (const row of db
      .prepare(
        "SELECT checkpoint,count(*) AS n FROM acknowledgement_records WHERE json_extract(record,'$.compatibilityOnly') IS NOT 1 GROUP BY checkpoint",
      )
      .all())
      recordCounts.set(String(row.checkpoint), Number(row.n));
  if (version === 6 && !includeRecords)
    for (const [checkpoint, pairs] of reviews)
      recordCounts.set(checkpoint, pairs.length);
  return rows.map(({ lineageKnown, parentId, ...row }) =>
    revisionSchema.parse({
      ...row,
      ...(lineageKnown ? { parentId } : {}),
      ...(!includeRecords
        ? { reviewRecordCount: recordCounts.get(String(row.id)) ?? 0 }
        : {}),
      ...(version >= 7 && includeRecords
        ? { reviewRecords: records.get(String(row.id)) ?? [] }
        : {}),
      ...(reviews.has(String(row.id))
        ? { reviewedAgainst: reviews.get(String(row.id))! }
        : {}),
    }),
  );
}

export type BranchState = "unreviewed" | "reviewed" | "unknown" | "all";
export interface BranchRow {
  id: string;
  label: string;
  reviewed: boolean;
  lineage: "recorded" | "unknown";
}
export interface Page<T> {
  items: T[];
  total: number;
}

// Stores before version 7 predate lineage and review tables: they are read
// whole, as before (they were written by releases that capped them).
const paged = (version: number) => version >= 7;
const slice = <T>(items: T[], offset: number, limit: number): Page<T> => ({
  items: items.slice(offset, offset + limit),
  total: items.length,
});

const revisionColumns =
  "c.id,c.label,c.created,c.source,c.snapshot AS snapshotHash,p.checkpoint AS lineageKnown,p.parent AS parentId";
const fromCheckpoints =
  "FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id LEFT JOIN checkpoint_parents p ON p.checkpoint=c.id";

function revisionRow(db: Database, row: Record<string, unknown>) {
  const id = String(row.id);
  const reviewedAgainst = db
    .prepare(
      "SELECT against FROM checkpoint_reviews WHERE checkpoint=? ORDER BY against",
    )
    .all(id)
    .map((r) => String(r.against));
  const reviewRecordCount = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM acknowledgement_records WHERE checkpoint=? AND json_extract(record,'$.compatibilityOnly') IS NOT 1",
      )
      .get(id)?.n ?? 0,
  );
  const { lineageKnown, parentId, ...rest } = row;
  return revisionSchema.parse({
    ...rest,
    ...(lineageKnown ? { parentId } : {}),
    reviewRecordCount,
    ...(reviewedAgainst.length ? { reviewedAgainst } : {}),
  });
}

/** Newest first; `query` matches labels (case-insensitive substring). */
export function revisionPage(
  db: Database,
  version: number,
  offset: number,
  limit: number,
  query = "",
) {
  if (!paged(version))
    return slice(
      listRevisions(db, version, false).filter((r) =>
        r.label.toLowerCase().includes(query.toLowerCase()),
      ),
      offset,
      limit,
    );
  const where = query ? " WHERE instr(lower(c.label), lower(?)) > 0" : "";
  const args = query ? [query] : [];
  const total = Number(
    db.prepare(`SELECT count(*) AS n ${fromCheckpoints}${where}`).get(...args)
      ?.n ?? 0,
  );
  const items = db
    .prepare(
      `SELECT ${revisionColumns} ${fromCheckpoints}${where} ORDER BY l.ordinal DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset)
    .map((row) => revisionRow(db, row));
  return { items, total };
}

/** The named revisions that exist, in the order asked. */
export function revisionsById(
  db: Database,
  version: number,
  ids: readonly string[],
) {
  if (!paged(version)) {
    const wanted = new Set(ids);
    return listRevisions(db, version, false).filter((r) => wanted.has(r.id));
  }
  const one = db.prepare(
    `SELECT ${revisionColumns} ${fromCheckpoints} WHERE c.id=?`,
  );
  return [...new Set(ids)].flatMap((id) => {
    const row = one.get(id);
    return row ? [revisionRow(db, row)] : [];
  });
}

// Tips: checkpoints nothing continues from, outside the active version's
// ancestry. A tip is reviewed when a review of it names an ancestor of the
// active version. Same rule as `branchReview`, evaluated by SQLite.
const tips = `WITH RECURSIVE anc(id) AS (
    SELECT ?1 UNION SELECT p.parent FROM checkpoint_parents p JOIN anc ON p.checkpoint=anc.id WHERE p.parent IS NOT NULL
  ), tips AS (
    SELECT c.id, c.label, l.ordinal, p.checkpoint IS NOT NULL AS recorded,
      EXISTS (SELECT 1 FROM checkpoint_reviews r WHERE r.checkpoint=c.id AND r.against IN anc) AS reviewed
    FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id
    LEFT JOIN checkpoint_parents p ON p.checkpoint=c.id
    WHERE NOT EXISTS (SELECT 1 FROM checkpoint_parents q WHERE q.parent=c.id)
      AND c.id NOT IN anc
  )`;
const stateFilter: Record<BranchState, string> = {
  all: "1",
  unreviewed: "recorded AND NOT reviewed",
  reviewed: "recorded AND reviewed",
  unknown: "NOT recorded",
};
const matches = (b: BranchRow, state: BranchState) =>
  state === "all" ||
  (state === "unknown"
    ? b.lineage === "unknown"
    : b.lineage === "recorded" && b.reviewed === (state === "reviewed"));

/** One page of separate branches relative to `active`, newest first. */
export function branchPage(
  db: Database,
  version: number,
  active: string | null,
  state: BranchState,
  offset: number,
  limit: number,
): Page<BranchRow> {
  if (!paged(version))
    return slice(
      branchReview(listRevisions(db, version, false), active).filter((b) =>
        matches(b, state),
      ),
      offset,
      limit,
    );
  const filter = stateFilter[state];
  const total = Number(
    db
      .prepare(`${tips} SELECT count(*) AS n FROM tips WHERE ${filter}`)
      .get(active ?? "")?.n ?? 0,
  );
  const items = db
    .prepare(
      `${tips} SELECT id,label,recorded,reviewed FROM tips WHERE ${filter} ORDER BY ordinal DESC LIMIT ?2 OFFSET ?3`,
    )
    .all(active ?? "", limit, offset)
    .map((row) => ({
      id: String(row.id),
      label: String(row.label),
      reviewed: !!row.reviewed,
      lineage: row.recorded ? ("recorded" as const) : ("unknown" as const),
    }));
  return { items, total };
}

/** How many separate branches need review, were reviewed, or have unknown lineage. */
export function branchCounts(
  db: Database,
  version: number,
  active: string | null,
) {
  const count = (state: BranchState) =>
    branchPage(db, version, active, state, 0, 0).total;
  return {
    unreviewed: count("unreviewed"),
    unknown: count("unknown"),
    reviewed: count("reviewed"),
  };
}

/** The branch `id` forms relative to `active`, or null when it is not a separate branch. */
export function branchOf(
  db: Database,
  version: number,
  active: string | null,
  id: string,
): BranchRow | null {
  if (!paged(version))
    return (
      branchReview(listRevisions(db, version, false), active).find(
        (b) => b.id === id,
      ) ?? null
    );
  const row = db
    .prepare(`${tips} SELECT id,label,recorded,reviewed FROM tips WHERE id=?2`)
    .get(active ?? "", id);
  return row
    ? {
        id: String(row.id),
        label: String(row.label),
        reviewed: !!row.reviewed,
        lineage: row.recorded ? "recorded" : "unknown",
      }
    : null;
}

/** Which of `ids` are separate branches relative to `active` (one ancestry walk). */
export function branchesAmong(
  db: Database,
  version: number,
  active: string | null,
  ids: readonly string[],
): BranchRow[] {
  if (!ids.length) return [];
  const wanted = new Set(ids);
  if (!paged(version))
    return branchReview(listRevisions(db, version, false), active).filter((b) =>
      wanted.has(b.id),
    );
  return db
    .prepare(
      `${tips} SELECT id,label,recorded,reviewed FROM tips WHERE id IN (SELECT value FROM json_each(?2))`,
    )
    .all(active ?? "", JSON.stringify([...wanted]))
    .map((row) => ({
      id: String(row.id),
      label: String(row.label),
      reviewed: !!row.reviewed,
      lineage: row.recorded ? ("recorded" as const) : ("unknown" as const),
    }));
}

/** How many saved versions continue directly from `id`. */
export function childCount(db: Database, version: number, id: string) {
  if (!paged(version))
    return listRevisions(db, version, false).filter((r) => r.parentId === id)
      .length;
  return Number(
    db
      .prepare("SELECT count(*) AS n FROM checkpoint_parents WHERE parent=?")
      .get(id)?.n ?? 0,
  );
}

/** Every stored revision's id, label, created time and source, newest
 * first (the order of `listRevisions`), one row at a time. */
export function* revisionMetadata(
  db: Database,
  version: number,
): Generator<{ id: string; label: string; created: string; source: string }> {
  const sql =
    version >= 4
      ? "SELECT c.id,c.label,c.created,c.source FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id ORDER BY l.ordinal DESC"
      : version >= 3
        ? "SELECT id,label,created,source FROM checkpoints ORDER BY rowid DESC"
        : "SELECT id,label,created,source FROM revisions ORDER BY created DESC,id";
  for (const row of db.prepare(sql).iterate())
    yield {
      id: String(row.id),
      label: String(row.label),
      created: String(row.created),
      source: String(row.source),
    };
}

/** How many stored revisions carry a label. */
export function revisionLabelCount(
  db: Database,
  version: number,
  label: string,
): number {
  const table = version >= 3 ? "checkpoints" : "revisions";
  return Number(
    db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE label = ?`).get(label)
      ?.n ?? 0,
  );
}

