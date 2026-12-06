// SPDX-License-Identifier: MIT
/** Planning records for plan-version reads: from the rows when they are
 * current (`plan-rows.ts`), a record or a page at a time; from the native
 * plan document otherwise (parsed once, as before rows existed). Both give
 * the same answers; the document stays the source of truth.
 *
 * Plan versions plan the records of the native plan document
 * (`architecture/plan.json`), so every query is scoped to it. */
import type { DatabaseSync as Database } from "node:sqlite";
import { nativePlanPath } from "./import-merge.js";
import { planRowsFresh } from "./plan-rows.js";
import type { PlanItem } from "./schema.js";

export interface PlannedConnection {
  /** `plan:R1` */
  from: string;
  /** `plan:R2` */
  to: string;
  /** A connection kind, or `part-of` for the record's parent. */
  kind: string;
}

export interface PlanRecords {
  /** One record by ID (`R1`). */
  record(id: string): PlanItem | undefined;
  /** IDs of the records that `satisfies` this one. */
  satisfiersOf(id: string): string[];
  /** IDs of the records whose parent is this one. */
  partsOf(id: string): string[];
  /** Planned connections into this record, parts included (`part-of`). */
  connectionsInto(id: string): { from: string; kind: string }[];
  /** Every planned connection between records, in plan order: each
   * record's connections, then its parent (`part-of`). */
  planned(): Iterable<PlannedConnection>;
  /** Every record, one at a time, in plan order. */
  all(): Iterable<PlanItem>;
  /** One page of the records planned at a path, or under a folder
   * (`location.path` equal to it, or starting with it and "/"). */
  atPath(
    path: string,
    offset: number,
    limit: number,
    exact?: boolean,
  ): { total: number; items: PlanItem[] };
  /** Every record at a path (or under it unless `exact`), one at a time. */
  eachAtPath(path: string, exact?: boolean): Iterable<PlanItem>;
  /** How many records have this one as their parent. */
  partsCount(id: string): number;
  /** One page of a record's parts (records whose parent is it). */
  parts(
    id: string,
    offset: number,
    limit: number,
  ): { total: number; items: PlanItem[] };
}

/** At a path or under it; the empty path (the project) holds every placed record. */
const underPath = (location: string | undefined, path: string) =>
  !!location &&
  (!path ||
    location === path ||
    location.startsWith(path.replace(/\/+$/, "") + "/"));

const bare = (id: string) => id.replace(/^plan:/, "");

function fromRows(db: Database): PlanRecords {
  const doc = nativePlanPath;
  const one = db.prepare(
    "SELECT body FROM plan_records WHERE document = ? AND id = ? ORDER BY position LIMIT 1",
  );
  const satisfiers = db.prepare(
    "SELECT source FROM plan_record_links WHERE document = ? AND target = ? AND kind = 'satisfies' ORDER BY position, ordinal",
  );
  const parts = db.prepare(
    "SELECT id FROM plan_records WHERE document = ? AND parent = ? ORDER BY position",
  );
  const into = db.prepare(
    "SELECT position, 0 AS part, ordinal, source AS from_record, kind FROM plan_record_links WHERE document = ? AND target = ? " +
      "UNION ALL SELECT position, 1, 0, 'plan:' || id, 'part-of' FROM plan_records WHERE document = ? AND parent = ? " +
      "ORDER BY position, part, ordinal",
  );
  const planned = db.prepare(
    "SELECT position, 0 AS part, ordinal, source AS from_record, kind, target AS to_record FROM plan_record_links WHERE document = ? AND target LIKE 'plan:%' " +
      "UNION ALL SELECT position, 1, 0, 'plan:' || id, 'part-of', parent FROM plan_records WHERE document = ? AND parent IS NOT NULL " +
      "ORDER BY position, part, ordinal",
  );
  const page = (
    where: string,
    args: string[],
    offset: number,
    limit: number,
  ) => {
    const total = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM plan_records WHERE document = ? AND ${where}`,
        )
        .get(doc, ...args)?.n ?? 0,
    );
    const items = db
      .prepare(
        `SELECT body FROM plan_records WHERE document = ? AND ${where} ORDER BY position LIMIT ? OFFSET ?`,
      )
      .all(doc, ...args, limit, offset)
      .map((r) => JSON.parse(String(r.body)) as PlanItem);
    return { total, items };
  };
  const every = db.prepare(
    "SELECT body FROM plan_records WHERE document = ? ORDER BY position",
  );
  const partCount = db.prepare(
    "SELECT COUNT(*) AS n FROM plan_records WHERE document = ? AND parent = ?",
  );
  /** The location condition: the path itself, or also anything under it. */
  const at = (path: string, exact?: boolean): [string, string[]] => {
    if (exact) return ["location = ?", [path]];
    if (!path) return ["location IS NOT NULL", []];
    const prefix = path.replace(/\/+$/, "") + "/";
    return [
      "(location = ? OR (location >= ? AND location < ?))",
      [path, prefix, prefix + "\uffff"],
    ];
  };
  return {
    all: function* () {
      for (const r of every.iterate(doc))
        yield JSON.parse(String(r.body)) as PlanItem;
    },
    atPath: (path, offset, limit, exact) =>
      page(...at(path, exact), offset, limit),
    eachAtPath: function* (path, exact) {
      const [where, args] = at(path, exact);
      for (const r of db
        .prepare(
          `SELECT body FROM plan_records WHERE document = ? AND ${where} ORDER BY position`,
        )
        .iterate(doc, ...args))
        yield JSON.parse(String(r.body)) as PlanItem;
    },
    partsCount: (id) => Number(partCount.get(doc, "plan:" + bare(id))?.n ?? 0),
    parts: (id, offset, limit) =>
      page("parent = ?", ["plan:" + bare(id)], offset, limit),
    record: (id) => {
      const row = one.get(doc, bare(id));
      return row ? (JSON.parse(String(row.body)) as PlanItem) : undefined;
    },
    satisfiersOf: (id) =>
      satisfiers
        .all(doc, "plan:" + bare(id))
        .map((r) => bare(String(r.source))),
    partsOf: (id) =>
      parts.all(doc, "plan:" + bare(id)).map((r) => String(r.id)),
    connectionsInto: (id) => {
      const target = "plan:" + bare(id);
      return into.all(doc, target, doc, target).map((r) => ({
        from: String(r.from_record),
        kind: String(r.kind),
      }));
    },
    planned: function* () {
      for (const r of planned.iterate(doc, doc))
        yield {
          from: String(r.from_record),
          to: String(r.to_record),
          kind: String(r.kind),
        };
    },
  };
}

function fromItems(items: readonly PlanItem[]): PlanRecords {
  const byId = new Map<string, PlanItem>();
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
  const connections = (item: PlanItem): PlannedConnection[] => [
    ...item.links
      .filter((l) => l.target.startsWith("plan:"))
      .map((l) => ({ from: "plan:" + item.id, to: l.target, kind: l.kind })),
    ...(item.parent
      ? [{ from: "plan:" + item.id, to: item.parent, kind: "part-of" }]
      : []),
  ];
  const page = (matching: PlanItem[], offset: number, limit: number) => ({
    total: matching.length,
    items: matching.slice(offset, offset + limit),
  });
  return {
    all: () => items,
    atPath: (path, offset, limit, exact) =>
      page(
        items.filter((i) =>
          exact ? i.location?.path === path : underPath(i.location?.path, path),
        ),
        offset,
        limit,
      ),
    eachAtPath: (path, exact) =>
      items.filter((i) =>
        exact ? i.location?.path === path : underPath(i.location?.path, path),
      ),
    partsCount: (id) =>
      items.filter((i) => i.parent === "plan:" + bare(id)).length,
    parts: (id, offset, limit) =>
      page(
        items.filter((i) => i.parent === "plan:" + bare(id)),
        offset,
        limit,
      ),
    record: (id) => byId.get(bare(id)),
    satisfiersOf: (id) =>
      items
        .filter((i) =>
          i.links.some(
            (l) => l.kind === "satisfies" && l.target === "plan:" + bare(id),
          ),
        )
        .map((i) => i.id),
    partsOf: (id) =>
      items.filter((i) => i.parent === "plan:" + bare(id)).map((i) => i.id),
    connectionsInto: (id) =>
      items
        .flatMap(connections)
        .filter((c) => c.to === "plan:" + bare(id))
        .map(({ from, kind }) => ({ from, kind })),
    planned: () => items.flatMap(connections),
  };
}

/** The records of a plan read in full (an earlier revision's). */
export function planRecordsOf(items: readonly PlanItem[]): PlanRecords {
  return fromItems(items);
}

/** The records from the rows when they are current, else from `items`
 * (the parsed native plan, read only when needed). */
export function planRecordsReader(
  db: Database,
  items: () => readonly PlanItem[],
): PlanRecords {
  return planRowsFresh(db) ? fromRows(db) : fromItems(items());
}
