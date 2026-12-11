// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { compare } from "./identity.js";
import { prepared } from "./store-schema.js";
import {
  fingerprintHeader,
  previousFingerprint,
  recordFingerprint,
} from "./command-fingerprint.js";

// The stored layout of the command's completion record (C-62): a small
// header (graph_meta `command-complete`) and one row per path of its
// path-keyed lists (graph_command_rows). The header carries the record's
// fingerprint, which covers every row, so equal header text means equal
// rows. Header and rows are written in one transaction; the claim and the
// invalidation trigger remove only the header, and rows without a header
// are never read. graph_meta `command-rows` names the header the rows were
// last written with; neither the claim nor the trigger removes it, so a
// writer that still holds that record writes only the rows that changed.

/**
 * The record layout this build writes. The stored header is this id on a
 * line of its own, then the header's JSON: a build that decodes the whole
 * text as JSON (v1), or that writes another id, finds no record in it, as
 * when there is none.
 */
export const recordSchema = "pymtheg.graph-complete/v3";
const headerPrefix = `${recordSchema}\n`;

/** The header's fields from its stored text; throws unless it is this build's. */
function headerFields(text: string): Record<string, unknown> {
  if (!text.startsWith(headerPrefix))
    throw Error(`Not a ${recordSchema} record header`);
  return JSON.parse(text.slice(headerPrefix.length)) as Record<string, unknown>;
}

/** The record's lists stored as rows, each keyed by its records' paths. */
const rowKinds = ["inventory", "files", "contexts"] as const;
type RowKind = (typeof rowKinds)[number];
type Rows = Record<RowKind, readonly { path: string }[]>;

/** A record split into its header text and each list's row texts. */
export interface EncodedRecord {
  header: string;
  rows: Record<RowKind, { path: string; text: string }[]>;
}

export function encodeRecord(state: unknown): EncodedRecord {
  const { inventory, files, contexts, ...header } = state as Rows;
  const lists: Rows = { inventory, files, contexts };
  const rows = {} as EncodedRecord["rows"];
  for (const kind of rowKinds)
    rows[kind] = lists[kind].map((record) => ({
      path: record.path,
      text: JSON.stringify(record),
    }));
  return { header: headerPrefix + JSON.stringify(header), rows };
}

/**
 * The record a later read of `encoded` decodes: a fresh value, never one
 * the writer holds. Each list is in the order the reader rebuilds it
 * (`readRecord`), which is the order its writer made it in.
 */
export function decodeRecord(encoded: EncodedRecord): unknown {
  const state = headerFields(encoded.header);
  // One parse per list: each row text is one JSON value.
  for (const kind of rowKinds)
    state[kind] = JSON.parse(
      `[${encoded.rows[kind].map((row) => row.text).join(",")}]`,
    ) as unknown;
  return state;
}

/**
 * Makes the stored rows equal `encoded`'s. `stored`, when given, is what
 * the rows hold now: only the rows that differ from it are written or
 * removed. Without it every row is written whose text differs, and rows
 * of paths no longer in a list are removed.
 */
export function writeRows(
  db: DatabaseSync,
  encoded: EncodedRecord,
  stored?: EncodedRecord,
): void {
  const upsert = prepared(
    db,
    "INSERT INTO graph_command_rows VALUES (?,?,?) ON CONFLICT(kind,path) DO UPDATE SET record=excluded.record WHERE record IS NOT excluded.record",
  );
  if (stored) {
    const remove = prepared(
      db,
      "DELETE FROM graph_command_rows WHERE kind=? AND path=?",
    );
    for (const kind of rowKinds) {
      const before = new Map(
        stored.rows[kind].map((row) => [row.path, row.text]),
      );
      for (const row of encoded.rows[kind]) {
        if (before.get(row.path) !== row.text)
          upsert.run(kind, row.path, row.text);
        before.delete(row.path);
      }
      for (const path of before.keys()) remove.run(kind, path);
    }
    return;
  }
  const prune = prepared(
    db,
    "DELETE FROM graph_command_rows WHERE kind=? AND path NOT IN (SELECT value FROM json_each(?))",
  );
  for (const kind of rowKinds) {
    const rows = encoded.rows[kind];
    for (const row of rows) upsert.run(kind, row.path, row.text);
    prune.run(kind, JSON.stringify(rows.map((row) => row.path)));
  }
}

/**
 * The record stored with `header`, decoded: one read and one parse per
 * list. The files and contexts lists are made in SQLite's path order
 * (fileInventory, contextInventory), the inventory in `compare` order (the
 * walk), and each is rebuilt in that order.
 */
export function readRecord(db: DatabaseSync, header: string): unknown {
  return { ...headerFields(header), ...readLists(db) };
}

function readLists(db: DatabaseSync): Rows {
  const lists: Rows = { inventory: [], files: [], contexts: [] };
  for (const row of prepared(
    db,
    "SELECT kind,'['||group_concat(record,',' ORDER BY path)||']' AS list FROM graph_command_rows GROUP BY kind",
  ).all()) {
    const kind = row.kind as RowKind;
    if (!rowKinds.includes(kind)) throw Error(`Unknown record row: ${kind}`);
    lists[kind] = JSON.parse(row.list as string) as { path: string }[];
  }
  (lists.inventory as { path: string }[]).sort((a, b) =>
    compare(a.path, b.path),
  );
  return lists;
}

/** The layout before this one: same rows, another fingerprint. */
const previousPrefix = "pymtheg.graph-complete/v2\n";

/**
 * A v2 record re-encoded in this build's layout, when `header` is a v2
 * header and the stored rows (which the caller has paired with it) verify
 * under v2's fingerprint: the same values and rows, with this schema id
 * and this build's fingerprint of them. Undefined for any other header or
 * a record that does not verify, which then reads as no completion.
 */
export function upgradedRecord(
  db: DatabaseSync,
  header: string,
): EncodedRecord | undefined {
  if (!header.startsWith(previousPrefix)) return undefined;
  const fields = JSON.parse(header.slice(previousPrefix.length)) as Record<
    string,
    unknown
  >;
  const lists = readLists(db);
  const covered = (schema: unknown) =>
    fingerprintHeader(
      schema as string,
      fields.projectId,
      fields.configuration,
      fields.settings,
      fields.counts,
    );
  if (
    fields.schema !== previousPrefix.slice(0, -1) ||
    previousFingerprint(covered(fields.schema), lists) !== fields.fingerprint
  )
    return undefined;
  // Assigned in place, so the header keeps the field order a write makes.
  fields.schema = recordSchema;
  fields.fingerprint = recordFingerprint(covered(recordSchema), lists);
  return encodeRecord({ ...fields, ...lists });
}
