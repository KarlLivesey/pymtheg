// SPDX-License-Identifier: MIT
/**
 * The native plan's records (native-records.ts) read from the planning-record
 * rows (plan-rows.ts): a record, a record's links or a page of records at a
 * time, never every record held at once. The rows reflect one revision, the
 * active one when they are current (`planRowsFresh`); each answer is the one
 * reading that revision's documents gives.
 */
import type { DatabaseSync as Database } from "node:sqlite";
import { planEdges, planVisits } from "./model-documents.js";
import type { NativeRecord, NativeRecords } from "./native-records.js";
import { nativeSql } from "./import-merge.js";
import type { PlanItem } from "./schema.js";

/** `rows` while `current()` says they still reflect their revision, else
 * the records `own()` reads from that revision's own documents. */
export function whileCurrent(
  current: () => boolean,
  rows: NativeRecords,
  own: () => NativeRecords,
): NativeRecords {
  const source = () => (current() ? rows : own());
  return {
    paths: rows.paths,
    ofDocument: (path) => source().ofDocument(path),
    withId: (id) => source().withId(id),
    withTitle: (title) => source().withTitle(title),
    repeated: () => source().repeated(),
    owners: () => source().owners(),
    count: () => source().count(),
    edgeCount: () => source().edgeCount(),
    visits: () => source().visits(),
    linksInto: (target) => source().linksInto(target),
  };
}

/** The rows of the native documents `paths` (a revision's native plan, in
 * index order). */
export function nativeRecordsOfRows(
  db: Database,
  paths: readonly string[],
): NativeRecords {
  const native = nativeSql(paths, "document");
  const order = new Map(paths.map((path, i) => [path, i]));
  const rowOf = (r: Record<string, unknown>): NativeRecord => ({
    path: String(r.document),
    position: Number(r.position),
    item: JSON.parse(String(r.body)) as PlanItem,
  });
  const select = (where: string) =>
    db.prepare(
      `SELECT document, position, body FROM plan_records WHERE ${where} AND ${native} ORDER BY document, position`,
    );
  const byId = select("id = ?"),
    byTitle = select("title = ?"),
    byParent = select("parent = ?");
  const ofDocument = db.prepare(
    "SELECT document, position, body FROM plan_records WHERE document = ? ORDER BY position",
  );
  const linksInto = db.prepare(
    `SELECT l.ordinal, r.document, r.position, r.body FROM plan_record_links AS l JOIN plan_records AS r ON r.document = l.document AND r.position = l.position WHERE l.target = ? AND ${nativeSql(paths, "l.document")}`,
  );
  const count = (sql: string) => Number(db.prepare(sql).get()?.n ?? 0);
  let visits: number | undefined;
  return {
    paths,
    ofDocument: function* (path) {
      for (const r of ofDocument.iterate(path)) yield rowOf(r);
    },
    withId: (id) => byId.all(id).map(rowOf),
    withTitle: (title) => byTitle.all(title).map(rowOf),
    repeated: () =>
      db
        .prepare(
          `SELECT id FROM plan_records WHERE ${native} GROUP BY id HAVING count(*) > 1`,
        )
        .all()
        .map((r) => String(r.id)),
    owners: () =>
      db
        .prepare(
          `SELECT DISTINCT json_extract(body, '$.owner') AS owner FROM plan_records WHERE ${native}`,
        )
        .all()
        .map((r) => String(r.owner)),
    count: () =>
      count(`SELECT count(*) AS n FROM plan_records WHERE ${native}`),
    // A record's edges are its links and, when it has one, its parent.
    edgeCount: () =>
      count(
        `SELECT count(*) AS n FROM plan_record_links WHERE ${native}`,
      ) +
      count(
        `SELECT count(*) AS n FROM plan_records WHERE ${native} AND parent IS NOT NULL AND parent <> ''`,
      ),
    // Counted once, a record at a time.
    visits: () => {
      if (visits === undefined) {
        visits = 0;
        for (const r of db
          .prepare(`SELECT body FROM plan_records WHERE ${native}`)
          .iterate())
          visits += planVisits(JSON.parse(String(r.body)) as PlanItem);
      }
      return visits;
    },
    linksInto: (target) => {
      const found = [
        ...linksInto.all(target).map((r) => ({
          record: rowOf(r),
          edge: Number(r.ordinal),
        })),
        ...byParent.all(target).map((r) => {
          const record = rowOf(r);
          // The parent edge follows the record's links (`planEdges`).
          return {
            record,
            edge: planEdges(record.item, record.path, record.position)
              .length - 1,
          };
        }),
      ];
      return found.sort(
        (a, b) =>
          order.get(a.record.path)! - order.get(b.record.path)! ||
          a.record.position - b.record.position ||
          a.edge - b.edge,
      );
    },
  };
}
